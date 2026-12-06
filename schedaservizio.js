// Scheda del Servizio — popup stampa A4 (servizio selezionato dalla home)
import { testoNoteFineVisibile, senzaFraseImportoSerie } from './tratta-riepilogo.js';
import { idMezzo, mezzoSchedaSalvato, trovaAutomezzo, testoMezzoServizio } from './mezzo-etichetta.js';
import { risolviAccountCollegato } from './auth-session.js';

/** In stampa non si vede il richiamo al servizio principale della serie. */
function notePerStampaScheda(testo) {
    return senzaFraseImportoSerie(testo)
        .replace(/\s*Pagamento(?:\s+e\s+ricevuta(?:\s+n\.\s*\S+|\s+unica)?)?\s+sul servizio(?:\s+n\.?\s*\d+|\s+primo della serie)?\.?/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+\n/g, '\n')
        .trim();
}

/** La frase «Serie di N servizi…» resta solo nelle note di prelievo. */
function senzaNotaSerie(testo) {
    return String(testo || '')
        .split('\n')
        .filter((riga) => !/Serie di\s+\d+\s+servizi/i.test(riga))
        .join('\n')
        .trim();
}

let invoke;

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

function getIdServizioFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('id') || params.get('idservizio') || '').trim();
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML;
}

function setText(id, value) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = value == null || value === '' ? '' : String(value);
}

function setHtml(id, html) {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = html || '';
}

function formatDataDisplay(value) {
    if (!value) return '';
    const s = String(value).trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const [y, m, d] = s.slice(0, 10).split('-');
        return `${d}/${m}/${y}`;
    }
    return s;
}

function formatOraDisplay(value) {
    if (!value) return '';
    const s = String(value).trim();
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
    return s;
}

function isTruthishGratis(servizio) {
    const stato = String(servizio.stato_incasso || '').trim().toUpperCase();
    const tipo = String(servizio.tipo_pagamento || '').trim().toUpperCase();
    const pag = String(servizio.pagamento || '').replace(/€/g, '').replace(/\s/g, '');
    if (stato === 'GRATIS' || tipo === 'GRATIS') return true;
    const n = parseFloat(pag.replace(/\./g, '').replace(',', '.'));
    return !Number.isNaN(n) && n === 0 && (stato === 'GRATIS' || tipo === 'GRATIS' || pag === '0,00' || pag === '0.00');
}

function haCarrozzina(servizio) {
    const c = String(servizio.carrozzina || '').trim().toUpperCase();
    if (!c) return false;
    return c !== 'NO' && c !== 'FALSE' && c !== '0';
}

function formatAutomezzo(servizio, automezzi) {
    const auto = trovaAutomezzo(automezzi, servizio?.mezzo);
    if (!auto) return testoMezzoServizio(servizio, automezzi);
    const nome = [auto.marca, auto.modello]
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .join(' ');
    return nome || testoMezzoServizio(servizio, automezzi);
}

function targaDaMezzo(servizio, automezzi) {
    const auto = trovaAutomezzo(automezzi, servizio?.mezzo);
    return String(auto?.targa || '').trim();
}

/** Sulla scheda di un servizio già eseguito resta il mezzo che lo ha fatto. */
function testiMezzoScheda(servizio, automezzi) {
    const salvato = mezzoSchedaSalvato(servizio);
    if (salvato) {
        return { nome: salvato.nome, targa: salvato.targa };
    }

    const stato = String(servizio?.stato_servizio || '').trim().toUpperCase();
    if (stato === 'ESEGUITO') {
        const auto = trovaAutomezzo(automezzi, servizio?.mezzo);
        if (auto) {
            const nome = [idMezzo(auto), auto.marca, auto.modello]
                .map((p) => String(p || '').trim())
                .filter(Boolean)
                .join(' ');
            return { nome, targa: String(auto.targa || '').trim() };
        }
    }

    return {
        nome: formatAutomezzo(servizio, automezzi),
        targa: targaDaMezzo(servizio, automezzi)
    };
}

async function caricaTelefoniTrasportato(idsocio) {
    if (!idsocio || !invoke) {
        return { principale: '', altri: '' };
    }
    try {
        const completa = await invoke('get_socio_anagrafica', { idsocio: String(idsocio) });
        const telefoni = Array.isArray(completa?.telefoni) ? completa.telefoni : [];

        const formatUno = (t) => {
            const num = String(t?.telefono || '').trim();
            if (!num) return '';
            const rif = String(t?.riferimento || '').trim();
            return rif ? `${num} (${rif})` : num;
        };

        const principaleItem = telefoni.find((t) => t.principale && String(t.telefono || '').trim())
            || telefoni.find((t) => String(t.telefono || '').trim());

        const principale = principaleItem
            ? formatUno(principaleItem)
            : String(completa?.anagrafica?.telefono || '').trim();

        const altri = telefoni
            .filter((t) => {
                const num = String(t.telefono || '').trim();
                if (!num) return false;
                // Escludi il telefono già mostrato come principale
                if (principaleItem && t === principaleItem) return false;
                if (principaleItem && t.principale) return false;
                return true;
            })
            .map(formatUno)
            .filter(Boolean)
            .join(' · ');

        return { principale, altri };
    } catch (_) {
        return { principale: '', altri: '' };
    }
}

function caricaTelefonoDaNominativo(nomePersona, tesserati) {
    const nome = String(nomePersona || '').trim().toUpperCase();
    if (!nome) return '';
    const lista = Array.isArray(tesserati) ? tesserati : [];
    const found = lista.find(t => String(t.nominativo || '').trim().toUpperCase() === nome);
    return found?.telefono || '';
}

function popolaScheda(servizio, extra) {
    setText('ss-idservizio', servizio.id || '');
    setText('ss-data-sottocasa', formatDataDisplay(servizio.data_prelievo));
    setText('ss-data-destinazione', formatDataDisplay(servizio.ora_arrivo));
    setText('ss-ora-sottocasa', formatOraDisplay(servizio.ora_inizio));
    setText('ss-ora-arrivo', formatOraDisplay(servizio.ora_destinazione || extra.oraArrivo || ''));

    setText('ss-trasportato', servizio.socio_trasportato || '');
    setText('ss-telefono', extra.telefonoTrasportato || '');
    setText('ss-altri-telefoni', extra.altriTelefoniTrasportato || '');

    setText('ss-operatore-nome', servizio.operatore || '');
    setText('ss-operatore-tel', extra.telefonoOperatore || '');
    setText('ss-accompagnatore-nome', servizio.operatore_2 || extra.accompagnatore || '');
    setText('ss-accompagnatore-tel', extra.telefonoAccompagnatore || '');
    setText('ss-automezzo', extra.automezzoTesto || '');
    setText('ss-targa', extra.targa || '');

    const conCarrozzina = haCarrozzina(servizio);
    const checkStd = document.getElementById('ss-check-standard');
    const checkCarr = document.getElementById('ss-check-carrozzina');
    if (checkStd) checkStd.checked = !conCarrozzina;
    if (checkCarr) checkCarr.checked = conCarrozzina;
    setText('ss-carrozzina', conCarrozzina ? (servizio.carrozzina || '') : '');

    setText('ss-motivazione', servizio.motivazione || '');

    setText('ss-prelievo-comune', servizio.comune_prelievo || '');
    setText('ss-prelievo-indirizzo', servizio.luogo_prelievo || '');
    setHtml('ss-prelievo-note', escapeHtml(notePerStampaScheda(servizio.note_prelievo || '')).replace(/\n/g, '<br>'));

    setText('ss-destinazione-comune', servizio.comune_destinazione || '');
    setText('ss-destinazione-indirizzo', servizio.luogo_destinazione || '');
    setHtml('ss-destinazione-note', escapeHtml(servizio.note_arrivo || '').replace(/\n/g, '<br>'));

    const gratis = isTruthishGratis(servizio) ||
        String(servizio.stato_incasso || '').toUpperCase() === 'GRATIS' ||
        String(servizio.tipo_pagamento || '').toUpperCase() === 'GRATIS';
    const checkGratis = document.getElementById('ss-check-gratis');
    if (checkGratis) checkGratis.checked = gratis;

    setText('ss-donazione', servizio.pagamento || '');
    setText('ss-dona-con', servizio.tipo_pagamento || '');
    setText('ss-numero-ricevuta', servizio.numero_ricevuta || '');
    setText('ss-data-ricevuta', formatDataDisplay(servizio.data_ricevuta));

    setText('ss-km-uscita', servizio.km_uscita || '');
    setText('ss-km-rientro', servizio.km_rientro || '');
    setText('ss-km', servizio.km || '');
    setText('ss-tempo', formatOraDisplay(servizio.tempo) || servizio.tempo || '');
    setHtml('ss-note-fine', escapeHtml(notePerStampaScheda(senzaNotaSerie(testoNoteFineVisibile(servizio.note_fine_servizio)))).replace(/\n/g, '<br>'));
}

function parseKmConfronto(raw) {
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

function formattaKmMemorizzati(n) {
    const arrotondato = Math.round(n * 100) / 100;
    if (Number.isInteger(arrotondato)) return String(arrotondato);
    return String(arrotondato).replace('.', ',');
}

function chiediKmUscitaDiversi(kmMemorizzati) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('ss-dialog-km');
        const messaggio = document.getElementById('ss-dialog-km-messaggio');
        const btnUsa = document.getElementById('ss-dialog-km-usa');
        const btnIgnora = document.getElementById('ss-dialog-km-ignora');
        if (!overlay || !messaggio || !btnUsa || !btnIgnora) {
            resolve('ignora');
            return;
        }

        messaggio.textContent = `KM IN USCITA DIVERSI DA ULTIMI KM IN RIENTRO (${formattaKmMemorizzati(kmMemorizzati)})`;
        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');
        btnUsa.disabled = false;
        btnIgnora.disabled = false;

        let chiuso = false;
        const fine = (scelta) => {
            if (chiuso) return;
            chiuso = true;
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            btnUsa.removeEventListener('click', onUsa);
            btnIgnora.removeEventListener('click', onIgnora);
            overlay.removeEventListener('click', onSfondo);
            document.removeEventListener('keydown', onTasto);
            resolve(scelta);
        };
        const onUsa = (event) => {
            event.preventDefault();
            btnUsa.disabled = true;
            btnIgnora.disabled = true;
            fine('usa');
        };
        const onIgnora = (event) => {
            event.preventDefault();
            fine('ignora');
        };
        const onSfondo = (event) => {
            if (event.target === overlay) fine('annulla');
        };
        const onTasto = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                fine('annulla');
            }
        };

        btnUsa.addEventListener('click', onUsa);
        btnIgnora.addEventListener('click', onIgnora);
        overlay.addEventListener('click', onSfondo);
        document.addEventListener('keydown', onTasto);
        btnUsa.focus();
    });
}

async function salvaKmUscitaScheda(servizio, kmMemorizzati) {
    const testo = formattaKmMemorizzati(kmMemorizzati);
    const rientro = parseKmConfronto(servizio.km_rientro);
    const payload = {
        id: parseInt(servizio.id, 10),
        km_uscita: testo
    };
    setText('ss-km-uscita', testo);
    if (rientro != null) {
        const differenza = Math.round((rientro - kmMemorizzati) * 100) / 100;
        const kmTesto = formattaKmMemorizzati(differenza);
        payload.km = kmTesto;
        setText('ss-km', kmTesto);
    }
    const account = await risolviAccountCollegato(invoke).catch(() => '');
    if (account) payload.modificato_da = account;
    await invoke('update_servizio_completo', { payload });
    servizio.km_uscita = testo;
    if (payload.km) servizio.km = payload.km;
}

async function controllaKmUscitaScheda(servizio) {
    const kmInseriti = parseKmConfronto(servizio.km_uscita);
    const mezzo = String(servizio.mezzo || '').trim();
    if (kmInseriti == null || !mezzo || !invoke) return;

    let memorizzati = null;
    try {
        const risposta = await invoke('get_ultimo_km_rientro_precedente', {
            mezzo,
            escludiId: parseInt(servizio.id, 10) || 0,
            dataServizio: servizio.data_prelievo || ''
        });
        const km = Number(risposta?.km);
        if (Number.isFinite(km) && km > 0) memorizzati = km;
    } catch (error) {
        console.warn('Controllo km precedenti:', error);
        return;
    }

    if (memorizzati == null || Math.abs(kmInseriti - memorizzati) < 0.01) return;

    const scelta = await chiediKmUscitaDiversi(memorizzati);
    if (scelta !== 'usa') return;

    const status = document.getElementById('ss-status');
    try {
        await salvaKmUscitaScheda(servizio, memorizzati);
        if (status) status.textContent = `Servizio ${servizio.id} · km uscita aggiornati`;
    } catch (error) {
        console.error('Salvataggio km uscita:', error);
        setText('ss-km-uscita', servizio.km_uscita || '');
        setText('ss-km', servizio.km || '');
        if (status) status.textContent = 'Non sono riuscito a salvare i km memorizzati.';
    }
}

async function caricaScheda() {
    const loading = document.getElementById('ss-loading');
    const errore = document.getElementById('ss-errore');
    const page = document.getElementById('ss-page');
    const status = document.getElementById('ss-status');

    const id = getIdServizioFromUrl();
    if (!id) {
        if (loading) loading.hidden = true;
        if (errore) {
            errore.hidden = false;
            errore.textContent = 'ID servizio mancante nell\'indirizzo.';
        }
        return;
    }

    await initTauri();

    if (!invoke) {
        if (loading) loading.hidden = true;
        if (errore) {
            errore.hidden = false;
            errore.textContent = 'Apri questa scheda dall\'app AUSER (non dal browser).';
        }
        return;
    }

    try {
        await invoke('init_supabase_from_config').catch(() => {});
        const servizio = await invoke('get_servizio_completo', { servizioId: id });

        let automezzi = [];
        let tesserati = [];
        try {
            automezzi = await invoke('get_all_automezzi');
        } catch (_) { /* ignore */ }
        try {
            tesserati = await invoke('get_all_tesserati');
        } catch (_) { /* ignore */ }

        const telefoniTrasportato = await caricaTelefoniTrasportato(servizio.idsocio);
        const accompagnatoreNome = String(servizio.operatore_2 || '').trim();
        const telefonoOperatore = caricaTelefonoDaNominativo(servizio.operatore, tesserati);
        const telefonoAccompagnatore = caricaTelefonoDaNominativo(accompagnatoreNome, tesserati);
        const mezzoScheda = testiMezzoScheda(servizio, automezzi);

        popolaScheda(servizio, {
            telefonoTrasportato: telefoniTrasportato.principale,
            altriTelefoniTrasportato: telefoniTrasportato.altri,
            telefonoOperatore,
            accompagnatore: accompagnatoreNome,
            telefonoAccompagnatore,
            automezzoTesto: mezzoScheda.nome,
            targa: mezzoScheda.targa,
            oraArrivo: ''
        });

        if (loading) loading.hidden = true;
        if (errore) errore.hidden = true;
        if (page) page.hidden = false;
        if (status) status.textContent = `Servizio ${servizio.id}`;
        document.title = `Scheda servizio ${servizio.id} - AUSER Asti`;
        await controllaKmUscitaScheda(servizio);
    } catch (error) {
        console.error('Errore caricamento scheda:', error);
        if (loading) loading.hidden = true;
        if (errore) {
            errore.hidden = false;
            errore.textContent = `Errore: ${error}`;
        }
    }
}

async function chiudiFinestra() {
    if (isTauri()) {
        try {
            const { getCurrent } = await import('@tauri-apps/api/window');
            await getCurrent().close();
            return;
        } catch (err) {
            console.warn('Chiusura finestra:', err);
        }
    }
    if (window.opener) window.close();
    else window.history.back();
}

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('btn-stampa')?.addEventListener('click', () => window.print());
    document.getElementById('btn-chiudi')?.addEventListener('click', chiudiFinestra);
    await caricaScheda();
});
