/**
 * Etichetta e ricerca mezzo.
 * Nel servizio il campo Mezzo contiene IdAutomezzo.
 * Numero_Mezzo = "Numero_Interno"; ColoreMezzo è opzionale.
 */

export function idMezzo(mezzo) {
    if (!mezzo || mezzo.id == null) return '';
    const s = String(mezzo.id).trim();
    if (!s || s === '0') return '';
    if (s.endsWith('.0')) return s.slice(0, -2);
    return s;
}

/** Dati del mezzo salvati sul servizio già eseguito. */
export function mezzoSchedaSalvato(servizio) {
    if (!servizio) return null;
    const stato = String(servizio.stato_servizio || '').trim().toUpperCase();
    if (stato !== 'ESEGUITO') return null;

    const numero = String(servizio.mezzo_numero || '').trim();
    const marca = String(servizio.mezzo_marca || '').trim();
    const modello = String(servizio.mezzo_modello || '').trim();
    const targa = String(servizio.mezzo_targa || '').trim();
    if (!numero && !marca && !modello && !targa) return null;

    const nomeVeicolo = [marca, modello].filter(Boolean).join(' - ');
    let base = '';
    if (nomeVeicolo && targa) base = `${nomeVeicolo} (${targa})`;
    else if (nomeVeicolo) base = nomeVeicolo;
    else if (targa) base = `(${targa})`;

    return {
        nome: [numero, marca, modello].filter(Boolean).join(' '),
        targa,
        etichetta: [numero, base].filter(Boolean).join(' · ')
    };
}

export function etichettaMezzo(mezzo, opzioni = {}) {
    if (!mezzo) return '';
    const mostraColore = opzioni.conColore !== false;
    const nrInterno = String(mezzo.nr_automezzo || '').trim();
    const nome = [mezzo.marca, mezzo.modello]
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .join(' - ');
    const targa = String(mezzo.targa || '').trim();
    const colore = mostraColore ? String(mezzo.colore_mezzo || '').trim() : '';

    let base = '';
    if (nome && targa) base = `${nome} (${targa})`;
    else if (nome) base = nome;
    else if (targa) base = `(${targa})`;

    const parti = [];
    if (nrInterno) parti.push(nrInterno);
    if (base) parti.push(base);
    if (colore) parti.push(colore);

    if (parti.length) return parti.join(' · ');
    const id = idMezzo(mezzo);
    return id ? `Mezzo ${id}` : 'Mezzo';
}

function chiave(val) {
    const s = String(val ?? '').trim();
    if (!s) return '';
    return s.endsWith('.0') ? s.slice(0, -2) : s;
}

export function trovaAutomezzo(lista, idSalvato) {
    const key = chiave(idSalvato);
    if (!key) return null;
    const mezzi = Array.isArray(lista) ? lista : [];
    return mezzi.find((a) => idMezzo(a) === key)
        || mezzi.find((a) => chiave(a?.nr_automezzo) === key)
        || null;
}

export function testoMezzoServizio(servizio, lista) {
    const salvato = servizio?.mezzo ?? '';
    const auto = trovaAutomezzo(lista, salvato);
    if (auto) return etichettaMezzo(auto);
    const fallback = String(servizio?.mezzo_usato || '').trim();
    if (fallback) return fallback;
    return chiave(salvato);
}
