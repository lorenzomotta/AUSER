/**
 * Permessi voci sidebar (Programma).
 * Chiavi salvate in user_permissions.SidebarMenu (JSON testo).
 */

export const SIDEBAR_VOCI = [
    { key: 'calendario_servizi', btnId: 'btn-calendario-servizi', label: 'CALENDARIO SERVIZI' },
    { key: 'nuovo_servizio', btnId: 'btn-nuovo-servizio', label: 'NUOVO SERVIZIO' },
    { key: 'elenco_servizi', btnId: 'btn-elenco-servizi', label: 'GESTIONE SERVIZI' },
    { key: 'report_giorno', btnId: 'btn-report-giorno', label: 'REPORT DEL GIORNO' },
    { key: 'report_settimanale', btnId: 'btn-report-settimanale', label: 'REPORT SETTIMANALE' },
    { key: 'report_sharepoint', btnId: 'btn-report-sharepoint', label: 'REPORT SHAREPOINT (TEMP)' },
    { key: 'elenco_soci', btnId: 'btn-elenco-soci', label: 'GESTIONE SOCI' },
    { key: 'tratte_fuori_asti', btnId: 'btn-tratte-fuori-asti', label: 'TRATTE FUORI ASTI' },
    { key: 'elenco_mezzi', btnId: 'btn-elenco-mezzi', label: 'GESTIONE MEZZI' },
    { key: 'riepilogo_incassi', btnId: 'btn-riepilogo-incassi', label: 'INCASSI GIORNALIERI' },
    { key: 'elenco_operatori', btnId: 'btn-elenco-operatori', label: 'GESTIONE OPERATORI' },
    { key: 'riepilogo_pagamenti', btnId: 'btn-riepilogo-pagamenti', label: 'RIEPILOGO PAGAMENTI' },
    { key: 'verifica_tesseramenti', btnId: 'btn-verifica-tesseramenti', label: 'VERIFICA TESSERAMENTI' },
    { key: 'appunti', btnId: 'btn-appunti', label: 'AGENDA' }
];

/** Alias per UI (stesso elenco) */
export const SIDEBAR_VOCI_UI = SIDEBAR_VOCI;

/** Default: voci classiche ON; voci riservate OFF (si abilitano in Gestione utenti). */
export function defaultSidebarMenu() {
    const menu = {};
    for (const v of SIDEBAR_VOCI_UI) {
        const riservate = [
            'report_sharepoint',
            'riepilogo_incassi',
            'elenco_operatori',
            'riepilogo_pagamenti',
            'verifica_tesseramenti',
            'appunti'
        ].includes(v.key);
        menu[v.key] = !riservate;
    }
    return menu;
}

/** Tutte le voci abilitate (es. utente admin). */
export function fullSidebarMenu() {
    const menu = {};
    for (const v of SIDEBAR_VOCI_UI) {
        menu[v.key] = true;
    }
    return menu;
}

export function normalizzaSidebarMenu(raw) {
    const base = defaultSidebarMenu();
    if (raw == null || raw === '') return base;

    let obj = raw;
    if (typeof raw === 'string') {
        try {
            obj = JSON.parse(raw);
        } catch (_) {
            return base;
        }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return base;

    const out = { ...base };
    for (const v of SIDEBAR_VOCI_UI) {
        if (Object.prototype.hasOwnProperty.call(obj, v.key)) {
            out[v.key] = obj[v.key] === true || obj[v.key] === 'true' || obj[v.key] === 1;
        }
    }
    return out;
}

export function sidebarMenuToJson(menu) {
    return JSON.stringify(normalizzaSidebarMenu(menu));
}

/**
 * True se l'utente può vedere la voce.
 * Admin: sempre sì. Altrimenti dipende da Programma + flag menu.
 */
export function puoVedereSidebar(key, sessione) {
    if (!sessione) return false;
    if (sessione.is_admin === true) return true;
    if (sessione.programma !== true) return false;
    const menu = normalizzaSidebarMenu(sessione.sidebar_menu);
    return menu[key] === true;
}

/**
 * True se l'utente può fare backup Proton Drive alla chiusura.
 * Colonna dedicata user_permissions.ProtonDrive (come Programma / Calendario).
 * Admin: sempre sì.
 */
export function puoFareBackupProton(sessione) {
    if (!sessione) return false;
    if (sessione.is_admin === true) return true;
    return sessione.protondrive === true;
}

/** Applica hidden ai pulsanti sidebar in base alla sessione. */
export function applicaVisibilitaSidebar(sessione, root = document) {
    if (!sessione) return;
    const admin = sessione.is_admin === true;
    for (const v of SIDEBAR_VOCI) {
        if (!v.btnId) continue;
        const el = root.getElementById?.(v.btnId) || root.querySelector?.(`#${v.btnId}`);
        if (!el) continue;
        el.hidden = admin ? false : !puoVedereSidebar(v.key, sessione);
    }
}
