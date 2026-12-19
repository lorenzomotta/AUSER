/**
 * Esporta in Excel tutti i servizi caricati dal report SharePoint temporaneo.
 * Usa la libreria xlsx già presente nel progetto.
 */

import * as XLSX from 'xlsx';

const HEAD = [
    'ID',
    'DATA',
    'OPERATORE',
    'TRASPORTATO',
    'PRELIEVO_COMUNE',
    'COMUNE_DESTINAZIONE',
    'RICHIEDENTE',
    'CATEGORIA',
    'KM',
    'STATO'
];

function pad2(n) {
    return String(n).padStart(2, '0');
}

function fileDate() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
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

function formatData(value) {
    const d = parseData(value);
    if (!d) return value || '';
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function kmNumero(s) {
    if (s?.km_numero != null && Number.isFinite(Number(s.km_numero))) {
        return Number(s.km_numero);
    }
    const n = parseFloat(String(s?.km || '').replace(',', '.').replace(/[^\d.-]/g, ''));
    return Number.isNaN(n) ? 0 : n;
}

/**
 * @param {Array<object>} servizi elenco completo caricato da SharePoint
 * @param {(s: object) => string} categoriaFn funzione che classifica il servizio
 * @param {(key: string) => string} etichettaFn etichetta italiana della categoria
 */
export function esportaExcelReportSharePoint(servizi, categoriaFn, etichettaFn) {
    const lista = Array.isArray(servizi) ? servizi.slice() : [];
    if (!lista.length) {
        throw new Error('Nessun dato da esportare. Prima premi CARICA REPORT.');
    }

    lista.sort((a, b) => {
        const da = parseData(a.data_prelievo)?.getTime() || 0;
        const db = parseData(b.data_prelievo)?.getTime() || 0;
        if (da !== db) return da - db;
        return String(a.id || '').localeCompare(String(b.id || ''), 'it', { numeric: true });
    });

    const rows = lista.map((s) => {
        const cat = typeof categoriaFn === 'function' ? categoriaFn(s) : '';
        const label = typeof etichettaFn === 'function' ? etichettaFn(cat) : cat;
        return [
            s.id || '',
            formatData(s.data_prelievo),
            s.operatore || '',
            s.socio_trasportato || '',
            s.comune_prelievo || '',
            s.comune_destinazione || '',
            s.richiedente || '',
            label || '',
            kmNumero(s),
            s.stato_servizio || ''
        ];
    });

    const ws = XLSX.utils.aoa_to_sheet([
        ['REPORT SHAREPOINT — tabella completa servizi'],
        [`Esportato il ${fileDate()} — ${rows.length} righe`],
        [],
        HEAD,
        ...rows
    ]);

    ws['!cols'] = [
        { wch: 10 },
        { wch: 12 },
        { wch: 28 },
        { wch: 28 },
        { wch: 18 },
        { wch: 20 },
        { wch: 18 },
        { wch: 16 },
        { wch: 8 },
        { wch: 16 }
    ];

    const lastRow = 4 + rows.length;
    ws['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 3, c: 0 },
            e: { r: lastRow, c: HEAD.length - 1 }
        })
    };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Servizi');
    XLSX.writeFile(wb, `report-sharepoint-servizi-${fileDate()}.xlsx`);
}
