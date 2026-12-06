/**
 * Confronto cognome tra il nominativo digitato e i soci archiviati.
 * Il nominativo è "COGNOME NOME" (es. ROSSI MARIO, DE LUCA ANNA).
 */

const PARTICELLE = new Set([
    'DE', 'DI', 'DEL', 'DELLA', 'DELLO', 'DEGLI', 'DEI',
    'DA', 'DAL', 'DALLA', 'DALLO', 'D',
    'LA', 'LO', 'LI',
    'VAN', 'VON'
]);

function normalizzaPezo(testo) {
    return String(testo || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/['’]/g, '')
        .toUpperCase()
        .trim();
}

/** Cognome = prima parola, oppure "DE LUCA" se inizia con una particella. */
export function estraiCognome(nominativo) {
    const parti = String(nominativo || '').trim().split(/\s+/).filter(Boolean);
    if (!parti.length) return '';

    const pezzi = [];
    for (let i = 0; i < parti.length; i++) {
        const chiave = normalizzaPezo(parti[i]);
        const eParticella = PARTICELLE.has(chiave);
        if (pezzi.length === 0) {
            pezzi.push(parti[i]);
            if (!eParticella) break;
            continue;
        }
        pezzi.push(parti[i]);
        if (!eParticella) break;
    }
    return pezzi.join(' ');
}

export function chiaveCognome(nominativo) {
    return normalizzaPezo(estraiCognome(nominativo)).replace(/\s+/g, ' ');
}

export function stessoCognome(a, b) {
    const ca = chiaveCognome(a);
    const cb = chiaveCognome(b);
    return ca.length >= 2 && ca === cb;
}

export function testoDettaglioSocioArchiviato(socio) {
    const pezzi = [];
    const id = String(socio?.idsocio || '').trim();
    if (id) pezzi.push(`ID ${id}`);
    const cf = String(socio?.codicefiscale || '').trim();
    if (cf) pezzi.push(cf);
    const comune = String(socio?.residenza_comune || '').trim();
    if (comune) pezzi.push(comune);
    const tessera = String(socio?.scadenzatessera || '').trim();
    if (tessera) pezzi.push(`tessera ${tessera}`);
    return pezzi.join(' · ');
}

/**
 * Soci con spunta Archiviato e lo stesso cognome.
 * @param {(cmd: string, args?: object) => Promise<any>} invoke
 */
export async function cercaSociArchiviatiPerCognome(invoke, nominativo) {
    const chiave = chiaveCognome(nominativo);
    if (!invoke || chiave.length < 2) return [];

    const rows = await invoke('get_all_tesserati', { soloArchiviati: true });
    const lista = Array.isArray(rows) ? rows : [];
    return lista
        .filter((t) => chiaveCognome(t?.nominativo) === chiave)
        .sort((a, b) => String(a?.nominativo || '').localeCompare(String(b?.nominativo || ''), 'it', { sensitivity: 'base' }));
}

/**
 * Toglie solo la spunta Archiviato. La casella Attivo non si tocca: è per gli operatori.
 * @param {(cmd: string, args?: object) => Promise<any>} invoke
 */
export async function riattivaSocioArchiviato(invoke, idsocio) {
    const result = await invoke('get_socio_anagrafica', { idsocio: String(idsocio) });
    const anagrafica = result?.anagrafica;
    if (!anagrafica?.idsocio) {
        throw new Error('Socio archiviato non trovato');
    }
    const aggiornata = {
        ...anagrafica,
        archivia: false
    };
    await invoke('save_socio_anagrafica', { anagrafica: aggiornata });
    return aggiornata;
}
