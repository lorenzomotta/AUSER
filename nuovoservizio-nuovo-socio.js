/**
 * Modale "Nuovo socio" da Nuovo Servizio (pulsante accanto a TRASPORTATO).
 * Non-admin: solo nominativo, tipologia fissa NUOVO.
 * Admin: può scegliere la tipologia; opzione aggiuntiva per anagrafica + tesseramento.
 */
import { isAdmin, leggiSessione } from './auth-session.js';
import {
    chiaveCognome,
    estraiCognome,
    cercaSociArchiviatiPerCognome,
    riattivaSocioArchiviato,
    testoDettaglioSocioArchiviato
} from './socio-archiviati-cognome.js';

const TIPOLOGIA_NUOVO = 'NUOVO';

function isoToItalian(iso) {
    if (!iso || typeof iso !== 'string') return '';
    const parts = iso.trim().split('-');
    if (parts.length !== 3) return '';
    const [y, m, d] = parts;
    return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
}

function scadenzaFromAnno(anno) {
    const a = String(anno || '').trim();
    if (!a) return '';
    return `31/12/${a}`;
}

function val(id) {
    const el = document.getElementById(id);
    if (!el) return '';
    return String(el.value || '').trim();
}

function setVal(id, value) {
    const el = document.getElementById(id);
    if (el) el.value = value ?? '';
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function mostraErrore(msg) {
    const el = document.getElementById('ns-modal-nuovo-socio-errore');
    if (!el) return;
    if (msg) {
        el.textContent = msg;
        el.hidden = false;
    } else {
        el.textContent = '';
        el.hidden = true;
    }
}

function anagraficaToTesserato(anagrafica, tesseramento) {
    const a = anagrafica || {};
    const t = tesseramento || null;
    return {
        id: a.id || 0,
        idsocio: String(a.idsocio || ''),
        nominativo: a.nominativo || '',
        codicefiscale: a.codicefiscale || '',
        numerotessera: t?.numero || '',
        scadenzatessera: t?.scadenza || (t?.anno ? scadenzaFromAnno(t.anno) : ''),
        telefono: a.telefono || '',
        tipologiasocio: a.tipologiasocio || TIPOLOGIA_NUOVO,
        operatore: a.operatore ? 'SI' : 'NO',
        attivo: a.attivo === false ? 'NO' : 'SI',
        archivia: a.archivia ? 'true' : 'false',
        disponibilita: a.disponibilita || '',
        notaaggiuntiva: a.notaaggiuntiva || '',
        sesso: a.sesso || '',
        nascita_comune: a.nascita_comune || '',
        nascita_data: a.nascita_data || '',
        residenza_indirizzo: a.residenza_indirizzo || '',
        residenza_civico: a.residenza_civico || '',
        residenza_cap: a.residenza_cap || '',
        residenza_comune: a.residenza_comune || '',
        residenza_provincia: a.residenza_provincia || ''
    };
}

function tipologiasocioSelezionata() {
    const admin = isAdmin(leggiSessione());
    if (!admin) return TIPOLOGIA_NUOVO;
    return val('ns-ns-tipologia') || TIPOLOGIA_NUOVO;
}

function popolaSelectTipologia(lista, selected = TIPOLOGIA_NUOVO) {
    const select = document.getElementById('ns-ns-tipologia');
    if (!select) return;

    const set = new Set(
        (Array.isArray(lista) ? lista : [])
            .map((v) => String(v || '').trim())
            .filter(Boolean)
    );
    set.add(TIPOLOGIA_NUOVO);
    if (selected) set.add(selected);

    const options = [...set].sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
    select.innerHTML = options
        .map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`)
        .join('');

    select.value = set.has(selected) ? selected : TIPOLOGIA_NUOVO;
}

function resetForm() {
    setVal('ns-ns-idsocio', '');
    setVal('ns-ns-nominativo', '');
    popolaSelectTipologia([TIPOLOGIA_NUOVO], TIPOLOGIA_NUOVO);
    setVal('ns-ns-cf', '');
    setVal('ns-ns-sesso', '');
    setVal('ns-ns-nasc-comune', '');
    setVal('ns-ns-nasc-data', '');
    setVal('ns-ns-indirizzo', '');
    setVal('ns-ns-civico', '');
    setVal('ns-ns-cap', '');
    setVal('ns-ns-comune', '');
    setVal('ns-ns-prov', '');
    setVal('ns-ns-telefono', '');
    setVal('ns-ns-tess-anno', '');
    setVal('ns-ns-tess-numero', '');
    setVal('ns-ns-tess-data', '');
    setVal('ns-ns-tess-quota', '');

    const extraCheck = document.getElementById('ns-ns-extra-dati');
    if (extraCheck) extraCheck.checked = false;
    aggiornaVisibilitaExtra(false);
    mostraErrore('');
}

function aggiornaVisibilitaExtra(mostra) {
    const box = document.getElementById('ns-modal-extra-dati');
    if (box) box.hidden = !mostra;
}

function aggiornaUiRuolo() {
    const admin = isAdmin(leggiSessione());
    const opzione = document.getElementById('ns-modal-admin-opzione');
    const hint = document.getElementById('ns-modal-nuovo-socio-hint');
    const selectTipologia = document.getElementById('ns-ns-tipologia');

    if (opzione) opzione.hidden = !admin;
    if (selectTipologia) {
        selectTipologia.disabled = !admin;
        selectTipologia.title = admin
            ? 'Seleziona la tipologia socio'
            : 'Per gli utenti non admin la tipologia è sempre NUOVO';
    }

    if (hint) {
        hint.textContent = admin
            ? 'Inserisci almeno il nominativo e scegli la tipologia. Puoi anche aggiungere anagrafica e tesseramento.'
            : 'Inserisci il nominativo. La tipologia sarà impostata automaticamente su NUOVO.';
    }

    if (!admin) {
        const extraCheck = document.getElementById('ns-ns-extra-dati');
        if (extraCheck) extraCheck.checked = false;
        aggiornaVisibilitaExtra(false);
        popolaSelectTipologia([TIPOLOGIA_NUOVO], TIPOLOGIA_NUOVO);
    }
}

/**
 * @param {object} deps
 * @param {() => any} deps.getInvoke
 * @param {() => boolean} deps.isTauri
 * @param {(tesserato: object) => Promise<void>|void} deps.onSocioCreato
 */
export function setupNuovoSocioTrasportato(deps) {
    const { getInvoke, isTauri, onSocioCreato } = deps;

    const modal = document.getElementById('ns-modal-nuovo-socio');
    const btnApri = document.getElementById('btn-nuovo-socio-trasportato');
    const btnChiudi = document.getElementById('ns-modal-nuovo-socio-chiudi');
    const btnAnnulla = document.getElementById('ns-modal-nuovo-socio-annulla');
    const btnSalva = document.getElementById('ns-modal-nuovo-socio-salva');
    const form = document.getElementById('ns-form-nuovo-socio');
    const extraCheck = document.getElementById('ns-ns-extra-dati');
    let cognomeArchiviatiGiaVisto = '';
    let controlloArchiviatiInCorso = null;

    if (!modal || !btnApri) return;

    async function caricaTipologiePerAdmin(invoke) {
        if (!isAdmin(leggiSessione()) || !invoke) {
            popolaSelectTipologia([TIPOLOGIA_NUOVO], TIPOLOGIA_NUOVO);
            return;
        }
        try {
            const list = await invoke('get_all_tipologie_socio');
            popolaSelectTipologia(list, TIPOLOGIA_NUOVO);
        } catch (err) {
            console.warn('Caricamento tipologie socio:', err);
            popolaSelectTipologia([TIPOLOGIA_NUOVO], TIPOLOGIA_NUOVO);
        }
    }

    async function apriModale() {
        cognomeArchiviatiGiaVisto = '';
        resetForm();
        aggiornaUiRuolo();

        const invoke = getInvoke?.();
        if (isTauri?.() && invoke) {
            try {
                await invoke('init_supabase_from_config').catch(() => {});
                const [nextId] = await Promise.all([
                    invoke('get_next_idsocio'),
                    caricaTipologiePerAdmin(invoke)
                ]);
                setVal('ns-ns-idsocio', String(nextId || ''));
            } catch (err) {
                console.warn('Apertura modale nuovo socio:', err);
                setVal('ns-ns-idsocio', '');
                await caricaTipologiePerAdmin(invoke);
            }
        }

        modal.hidden = false;
        modal.setAttribute('aria-hidden', 'false');
        document.getElementById('ns-ns-nominativo')?.focus();
    }

    function chiudiModale() {
        cognomeArchiviatiGiaVisto = '';
        modal.hidden = true;
        modal.setAttribute('aria-hidden', 'true');
        resetForm();
    }

    function collectAnagraficaPayload() {
        const adminExtra = isAdmin(leggiSessione()) && Boolean(extraCheck?.checked);
        const tipologia = tipologiasocioSelezionata();
        const base = {
            id: 0,
            idsocio: val('ns-ns-idsocio'),
            nominativo: val('ns-ns-nominativo'),
            tipologiasocio: tipologia,
            codicefiscale: '',
            sesso: '',
            nascita_comune: '',
            nascita_data: '',
            residenza_indirizzo: '',
            residenza_civico: '',
            residenza_cap: '',
            residenza_comune: '',
            residenza_provincia: '',
            telefono: '',
            operatore: false,
            attivo: true,
            archivia: false,
            disponibilita: '',
            notaaggiuntiva: ''
        };

        if (!adminExtra) return base;

        return {
            ...base,
            codicefiscale: val('ns-ns-cf').toUpperCase(),
            sesso: val('ns-ns-sesso'),
            nascita_comune: val('ns-ns-nasc-comune'),
            nascita_data: isoToItalian(val('ns-ns-nasc-data')),
            residenza_indirizzo: val('ns-ns-indirizzo'),
            residenza_civico: val('ns-ns-civico'),
            residenza_cap: val('ns-ns-cap'),
            residenza_comune: val('ns-ns-comune'),
            residenza_provincia: val('ns-ns-prov').toUpperCase(),
            telefono: val('ns-ns-telefono')
        };
    }

    function collectTesseramentoOpzionale(idsocio) {
        const adminExtra = isAdmin(leggiSessione()) && Boolean(extraCheck?.checked);
        if (!adminExtra) return null;

        const anno = val('ns-ns-tess-anno');
        const numero = val('ns-ns-tess-numero');
        const dataIso = val('ns-ns-tess-data');
        const quota = val('ns-ns-tess-quota');

        if (!anno && !numero && !dataIso && !quota) return null;
        if (!anno) {
            throw new Error('Per il tesseramento indica almeno l\'anno.');
        }

        return {
            id: null,
            idsocio: String(idsocio),
            anno,
            numero,
            data: isoToItalian(dataIso),
            scadenza: scadenzaFromAnno(anno),
            tipologia: tipologiasocioSelezionata(),
            quota,
            note: ''
        };
    }

    function modaleArchiviatiAperto() {
        const overlay = document.getElementById('ns-dialog-archiviati');
        return Boolean(overlay && !overlay.hidden);
    }

    function chiudiModaleArchiviati(memorizzaCognome) {
        const overlay = document.getElementById('ns-dialog-archiviati');
        if (overlay) {
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
        }
        if (memorizzaCognome) {
            cognomeArchiviatiGiaVisto = chiaveCognome(val('ns-ns-nominativo'));
        }
    }

    function mostraModaleArchiviati(soci) {
        const overlay = document.getElementById('ns-dialog-archiviati');
        const testo = document.getElementById('ns-dialog-archiviati-testo');
        const lista = document.getElementById('ns-dialog-archiviati-lista');
        const errore = document.getElementById('ns-dialog-archiviati-errore');
        if (!overlay || !lista) return;

        if (errore) {
            errore.hidden = true;
            errore.textContent = '';
        }
        const cognome = estraiCognome(val('ns-ns-nominativo')).toUpperCase();
        if (testo) {
            testo.textContent = soci.length === 1
                ? `Con il cognome ${cognome} c'è già un socio archiviato. Puoi riattivarlo e usarlo in questo servizio, senza ricopiare i dati.`
                : `Con il cognome ${cognome} ci sono già ${soci.length} soci archiviati. Puoi riattivarne uno e usarlo in questo servizio, senza ricopiare i dati.`;
        }

        lista.innerHTML = soci.map((socio) => {
            const nome = escapeHtml(socio.nominativo || 'Senza nome');
            const dettagli = escapeHtml(testoDettaglioSocioArchiviato(socio));
            const id = escapeHtml(socio.idsocio || '');
            return `
                <div class="ns-archiviato-riga">
                    <div>
                        <div class="ns-archiviato-nome">${nome}</div>
                        ${dettagli ? `<div class="ns-archiviato-dettagli">${dettagli}</div>` : ''}
                    </div>
                    <button type="button" class="ns-dialog-btn ns-dialog-btn-riattiva" data-idsocio="${id}">RIATTIVA</button>
                </div>`;
        }).join('');

        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');
    }

    async function controllaCognomeTraArchiviati() {
        if (modal.hidden || modaleArchiviatiAperto()) return;
        const invoke = getInvoke?.();
        if (!isTauri?.() || !invoke) return;

        const nominativo = val('ns-ns-nominativo');
        const chiave = chiaveCognome(nominativo);
        if (chiave.length < 2 || chiave === cognomeArchiviatiGiaVisto) return;

        try {
            await invoke('init_supabase_from_config').catch(() => {});
            const trovati = await cercaSociArchiviatiPerCognome(invoke, nominativo);
            if (chiaveCognome(val('ns-ns-nominativo')) !== chiave || modal.hidden) return;
            cognomeArchiviatiGiaVisto = chiave;
            if (!trovati.length) return;
            mostraModaleArchiviati(trovati);
        } catch (error) {
            console.warn('Controllo soci archiviati:', error);
        }
    }

    async function riattivaDaModaleServizio(idsocio, bottone) {
        const errore = document.getElementById('ns-dialog-archiviati-errore');
        const invoke = getInvoke?.();
        if (!invoke || !idsocio) return;
        if (bottone) {
            bottone.disabled = true;
            bottone.textContent = '...';
        }
        try {
            await invoke('init_supabase_from_config').catch(() => {});
            const aggiornata = await riattivaSocioArchiviato(invoke, idsocio);
            try {
                const { emit } = await import('@tauri-apps/api/event');
                await emit('socio-anagrafica-saved', aggiornata);
            } catch (err) {
                console.warn('Notifica riattivazione socio:', err);
            }
            const tesserato = anagraficaToTesserato(aggiornata, null);
            chiudiModaleArchiviati(false);
            chiudiModale();
            await onSocioCreato?.(tesserato);
        } catch (error) {
            console.error('Riattivazione socio archiviato:', error);
            if (errore) {
                errore.textContent = `Non sono riuscito a riattivare: ${error?.message || error}`;
                errore.hidden = false;
            }
            if (bottone) {
                bottone.disabled = false;
                bottone.textContent = 'RIATTIVA';
            }
        }
    }

    async function salvaNuovoSocio() {
        if (controlloArchiviatiInCorso) {
            try { await controlloArchiviatiInCorso; } catch (_) { /* il controllo non blocca il salvataggio */ }
        }
        if (modaleArchiviatiAperto()) return;

        mostraErrore('');
        const nominativo = val('ns-ns-nominativo');
        if (!nominativo) {
            mostraErrore('Il nominativo è obbligatorio.');
            document.getElementById('ns-ns-nominativo')?.focus();
            return;
        }

        const invoke = getInvoke?.();
        if (!isTauri?.() || !invoke) {
            mostraErrore('Apri questa pagina dall\'app AUSER.');
            return;
        }

        let tessPayload = null;
        try {
            tessPayload = collectTesseramentoOpzionale(val('ns-ns-idsocio'));
        } catch (err) {
            mostraErrore(String(err?.message || err));
            return;
        }

        if (btnSalva) {
            btnSalva.disabled = true;
            btnSalva.textContent = 'SALVATAGGIO...';
        }

        try {
            await invoke('init_supabase_from_config').catch(() => {});

            let idsocio = val('ns-ns-idsocio');
            if (!idsocio) {
                idsocio = String(await invoke('get_next_idsocio'));
                setVal('ns-ns-idsocio', idsocio);
            }

            const tipologia = tipologiasocioSelezionata();
            try {
                await invoke('add_tipologia_socio', { tipologia });
            } catch (_) {
                /* già presente: ok */
            }

            const anagrafica = {
                ...collectAnagraficaPayload(),
                idsocio,
                nominativo,
                tipologiasocio: tipologia
            };

            const saved = await invoke('create_socio_anagrafica', { anagrafica });
            const idsocioFinale = saved?.idsocio || idsocio;

            let savedTess = null;
            if (tessPayload) {
                savedTess = await invoke('save_tesseramento', {
                    tesseramento: {
                        ...tessPayload,
                        idsocio: idsocioFinale,
                        tipologia
                    }
                });
            }

            const tesserato = anagraficaToTesserato(
                { ...anagrafica, ...(saved || {}), idsocio: idsocioFinale, tipologiasocio: tipologia },
                savedTess
            );

            chiudiModale();
            await onSocioCreato?.(tesserato);
        } catch (error) {
            console.error('Nuovo socio da servizio:', error);
            mostraErrore(String(error?.message || error || 'Salvataggio non riuscito'));
        } finally {
            if (btnSalva) {
                btnSalva.disabled = false;
                btnSalva.textContent = 'SALVA';
            }
        }
    }

    btnApri.addEventListener('click', (e) => {
        e.preventDefault();
        apriModale();
    });
    btnChiudi?.addEventListener('click', chiudiModale);
    btnAnnulla?.addEventListener('click', chiudiModale);
    btnSalva?.addEventListener('click', salvaNuovoSocio);

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        salvaNuovoSocio();
    });

    extraCheck?.addEventListener('change', () => {
        aggiornaVisibilitaExtra(Boolean(extraCheck.checked));
    });

    document.getElementById('ns-ns-nominativo')?.addEventListener('blur', () => {
        controlloArchiviatiInCorso = controllaCognomeTraArchiviati().finally(() => {
            controlloArchiviatiInCorso = null;
        });
    });
    document.getElementById('ns-dialog-archiviati-continua')?.addEventListener('click', () => {
        chiudiModaleArchiviati(true);
    });
    document.getElementById('ns-dialog-archiviati-lista')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-idsocio]');
        if (!btn) return;
        riattivaDaModaleServizio(btn.getAttribute('data-idsocio'), btn);
    });

    modal.addEventListener('click', (e) => {
        if (e.target === modal) chiudiModale();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (modaleArchiviatiAperto()) {
            e.preventDefault();
            chiudiModaleArchiviati(true);
            return;
        }
        if (!modal.hidden) {
            e.preventDefault();
            chiudiModale();
        }
    });
}
