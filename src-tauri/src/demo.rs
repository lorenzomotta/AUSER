//! Modalità DEMO: dati finti in memoria, nessuna chiamata a Supabase.
//! All'attivazione si caricano soci/mezzi/servizi di esempio.
//! Alla disattivazione (logout / chiusura sessione) tutto viene cancellato.

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static DEMO_ACTIVE: AtomicBool = AtomicBool::new(false);
static DEMO_STORE: Mutex<Option<DemoStore>> = Mutex::new(None);

#[derive(Debug, Default)]
struct DemoStore {
    /// Chiave = tipo logico (es. "tesserati", "servizi"), non il nome tabella reale
    tables: HashMap<String, Vec<Value>>,
    next_id: HashMap<String, u64>,
}

impl DemoStore {
    fn next_id_for(&mut self, table: &str) -> u64 {
        let n = self.next_id.entry(table.to_string()).or_insert(1000);
        *n += 1;
        *n
    }
}

pub fn is_active() -> bool {
    DEMO_ACTIVE.load(Ordering::SeqCst)
}

pub fn attiva() {
    let mut store = DemoStore::default();
    seed_dati(&mut store);
    if let Ok(mut guard) = DEMO_STORE.lock() {
        *guard = Some(store);
    }
    DEMO_ACTIVE.store(true, Ordering::SeqCst);
    println!("✓ Modalità DEMO attiva (dati finti in memoria)");
}

pub fn disattiva() {
    DEMO_ACTIVE.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = DEMO_STORE.lock() {
        *guard = None;
    }
    println!("✓ Modalità DEMO disattivata (dati finti cancellati)");
}

fn with_store_mut<T>(f: impl FnOnce(&mut DemoStore) -> T) -> Result<T, String> {
    if !is_active() {
        return Err("Modalità DEMO non attiva".to_string());
    }
    let mut guard = DEMO_STORE
        .lock()
        .map_err(|_| "Lock demo non disponibile".to_string())?;
    let store = guard
        .as_mut()
        .ok_or_else(|| "Store DEMO non inizializzato".to_string())?;
    Ok(f(store))
}

fn with_store<T>(f: impl FnOnce(&DemoStore) -> T) -> Result<T, String> {
    if !is_active() {
        return Err("Modalità DEMO non attiva".to_string());
    }
    let guard = DEMO_STORE
        .lock()
        .map_err(|_| "Lock demo non disponibile".to_string())?;
    let store = guard
        .as_ref()
        .ok_or_else(|| "Store DEMO non inizializzato".to_string())?;
    Ok(f(store))
}

fn row_get_ci<'a>(row: &'a Value, col: &str) -> Option<&'a Value> {
    let obj = row.as_object()?;
    let col_l = col.to_lowercase();
    obj.iter()
        .find(|(k, _)| k.to_lowercase() == col_l)
        .map(|(_, v)| v)
}

fn json_as_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

fn values_equal(row_val: &Value, expected: &str) -> bool {
    let expected = expected.trim().trim_matches('"');
    match row_val {
        Value::Bool(b) => {
            let e = expected.to_ascii_lowercase();
            (*b && (e == "true" || e == "1" || e == "si" || e == "sì"))
                || (!*b && (e == "false" || e == "0" || e == "no"))
        }
        Value::Number(n) => {
            if let Ok(ei) = expected.parse::<i64>() {
                n.as_i64() == Some(ei)
            } else if let Ok(ef) = expected.parse::<f64>() {
                n.as_f64()
                    .map(|f| (f - ef).abs() < f64::EPSILON)
                    .unwrap_or(false)
            } else {
                json_as_string(&Value::Number(n.clone())) == expected
            }
        }
        Value::String(s) => s.trim() == expected || s == expected,
        Value::Null => expected.is_empty() || expected.eq_ignore_ascii_case("null"),
        other => json_as_string(other) == expected,
    }
}

fn is_nullish(row_val: &Value) -> bool {
    row_val.is_null() || row_val.as_str().map(|s| s.trim().is_empty()).unwrap_or(false)
}

fn match_op(row_val: &Value, op: &str, expected: &str) -> bool {
    let expected = expected.trim().trim_matches('"');
    let row_s = json_as_string(row_val);
    match op {
        "eq" => values_equal(row_val, expected),
        "neq" => !values_equal(row_val, expected),
        "gt" => row_s.as_str() > expected,
        "gte" => row_s.as_str() >= expected,
        "lt" => row_s.as_str() < expected,
        "lte" => row_s.as_str() <= expected,
        "like" | "ilike" => {
            let pattern = expected
                .trim_matches('*')
                .trim_matches('%')
                .to_ascii_lowercase();
            if pattern.is_empty() {
                true
            } else {
                row_s.to_ascii_lowercase().contains(&pattern)
            }
        }
        "is" => {
            let e = expected.to_ascii_lowercase();
            if e == "null" {
                is_nullish(row_val)
            } else if e == "true" {
                matches!(row_val, Value::Bool(true))
            } else if e == "false" {
                matches!(row_val, Value::Bool(false))
            } else {
                values_equal(row_val, expected)
            }
        }
        // PostgREST: Col=not.is.null
        "not" => {
            if expected.eq_ignore_ascii_case("is.null") || expected.eq_ignore_ascii_case("null") {
                !is_nullish(row_val)
            } else {
                !values_equal(row_val, expected)
            }
        }
        "in" => {
            let inner = expected
                .trim()
                .trim_start_matches('(')
                .trim_end_matches(')');
            inner
                .split(',')
                .map(|p| p.trim().trim_matches('"'))
                .any(|p| values_equal(row_val, p))
        }
        _ => values_equal(row_val, expected),
    }
}

/// Condizione singola `Col=op.val` (senza &).
fn match_single_cond(row: &Value, cond: &str) -> bool {
    let cond = cond.trim().trim_start_matches('(').trim_end_matches(')');
    if cond.is_empty() {
        return true;
    }
    let Some((col, rest)) = cond.split_once('=') else {
        return true;
    };
    let col = col.trim();
    let rest = rest.trim();
    // or=(a,b) / and=(a,b) annidati
    if col.eq_ignore_ascii_case("or") {
        return match_or_group(row, rest);
    }
    if col.eq_ignore_ascii_case("and") {
        return match_and_group(row, rest);
    }
    let (op, val) = if let Some((o, v)) = rest.split_once('.') {
        (o, v)
    } else {
        ("eq", rest)
    };
    match row_get_ci(row, col) {
        Some(v) => match_op(v, op, val),
        None => {
            // Colonna assente ≈ null
            (op == "is" && val.eq_ignore_ascii_case("null"))
                || (op == "eq" && (val.is_empty() || val.eq_ignore_ascii_case("null")))
                || (op == "not"
                    && !(val.eq_ignore_ascii_case("is.null") || val.eq_ignore_ascii_case("null")))
        }
    }
}

/// `or=(Cond1,Cond2,...)` oppure `(Cond1,Cond2)` già senza prefisso.
fn match_or_group(row: &Value, raw: &str) -> bool {
    let inner = raw
        .trim()
        .trim_start_matches('(')
        .trim_end_matches(')');
    if inner.is_empty() {
        return true;
    }
    split_top_level_commas(inner)
        .into_iter()
        .any(|c| match_single_cond(row, c))
}

fn match_and_group(row: &Value, raw: &str) -> bool {
    let inner = raw
        .trim()
        .trim_start_matches('(')
        .trim_end_matches(')');
    if inner.is_empty() {
        return true;
    }
    split_top_level_commas(inner)
        .into_iter()
        .all(|c| match_single_cond(row, c))
}

/// Spezza per virgole fuori dalle parentesi.
fn split_top_level_commas(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut depth = 0i32;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                let piece = s[start..i].trim();
                if !piece.is_empty() {
                    out.push(piece);
                }
                start = i + 1;
            }
            _ => {}
        }
    }
    let piece = s[start..].trim();
    if !piece.is_empty() {
        out.push(piece);
    }
    out
}

/// Parsing filtri PostgREST: `Col=eq.val&or=(A.is.null,A.eq.false)`
fn row_matches_filter(row: &Value, filter: Option<&str>) -> bool {
    let Some(filter) = filter.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };

    for part in split_ampersand_top_level(filter) {
        if !match_single_cond(row, part) {
            return false;
        }
    }
    true
}

fn split_ampersand_top_level(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut depth = 0i32;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            '&' if depth == 0 => {
                let piece = s[start..i].trim();
                if !piece.is_empty() {
                    out.push(piece);
                }
                start = i + 1;
            }
            _ => {}
        }
    }
    let piece = s[start..].trim();
    if !piece.is_empty() {
        out.push(piece);
    }
    out
}

fn row_matches_filtri_pairs(row: &Value, filtri: &[(String, String)]) -> bool {
    for (col, rest) in filtri {
        let col = col.trim();
        let rest = rest.trim();
        // PostgREST: chiave "or" / "and" con valore "(Cond1,Cond2)"
        if col.eq_ignore_ascii_case("or") {
            if !match_or_group(row, rest) {
                return false;
            }
            continue;
        }
        if col.eq_ignore_ascii_case("and") {
            if !match_and_group(row, rest) {
                return false;
            }
            continue;
        }
        let cond = format!("{}={}", col, rest);
        if !match_single_cond(row, &cond) {
            return false;
        }
    }
    true
}

fn sort_rows(rows: &mut [Value], order: Option<&str>) {
    let Some(order) = order.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let first = order.split(',').next().unwrap_or(order).trim();
    let mut parts = first.split('.');
    let col = parts.next().unwrap_or("").trim();
    if col.is_empty() {
        return;
    }
    let asc = parts
        .next()
        .unwrap_or("asc")
        .trim()
        .ne("desc");

    rows.sort_by(|a, b| {
        let sa = row_get_ci(a, col)
            .map(json_as_string)
            .unwrap_or_default();
        let sb = row_get_ci(b, col)
            .map(json_as_string)
            .unwrap_or_default();
        if asc {
            sa.cmp(&sb)
        } else {
            sb.cmp(&sa)
        }
    });
}

fn project_columns(row: &Value, columns: Option<&str>) -> Value {
    let Some(cols) = columns.map(str::trim).filter(|s| !s.is_empty() && *s != "*") else {
        return row.clone();
    };
    let Some(obj) = row.as_object() else {
        return row.clone();
    };
    let mut out = Map::new();
    for col in cols.split(',') {
        let col = col.trim();
        if col.is_empty() {
            continue;
        }
        if let Some(v) = row_get_ci(row, col) {
            // Mantieni il nome colonna originale se presente
            let key = obj
                .keys()
                .find(|k| k.eq_ignore_ascii_case(col))
                .cloned()
                .unwrap_or_else(|| col.to_string());
            out.insert(key, v.clone());
        }
    }
    if out.is_empty() {
        row.clone()
    } else {
        Value::Object(out)
    }
}

/// SELECT da store demo (equivalente a fetch_table)
pub fn select(
    table_type: &str,
    filter: Option<&str>,
    columns: Option<&str>,
    order: Option<&str>,
) -> Result<Vec<Value>, String> {
    with_store(|store| {
        let mut rows: Vec<Value> = store
            .tables
            .get(table_type)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|r| row_matches_filter(r, filter))
            .collect();
        sort_rows(&mut rows, order);
        rows.into_iter()
            .map(|r| project_columns(&r, columns))
            .collect()
    })
}

/// SELECT con limit
pub fn select_limit(
    table_type: &str,
    filter: Option<&str>,
    order: Option<&str>,
    limit: usize,
    columns: Option<&str>,
) -> Result<Vec<Value>, String> {
    let mut rows = select(table_type, filter, columns, order)?;
    if rows.len() > limit {
        rows.truncate(limit);
    }
    Ok(rows)
}

/// SELECT paginato + totale
pub fn select_page(
    table_type: &str,
    filtri: &[(String, String)],
    order: &str,
    offset: usize,
    limit: usize,
    columns: Option<&str>,
) -> Result<(Vec<Value>, u64), String> {
    with_store(|store| {
        let mut rows: Vec<Value> = store
            .tables
            .get(table_type)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|r| row_matches_filtri_pairs(r, filtri))
            .collect();
        sort_rows(&mut rows, Some(order));
        let totale = rows.len() as u64;
        let end = (offset + limit).min(rows.len());
        let page = if offset >= rows.len() {
            Vec::new()
        } else {
            rows[offset..end]
                .iter()
                .map(|r| project_columns(r, columns))
                .collect()
        };
        (page, totale)
    })
}

/// INSERT: aggiunge riga e restituisce la riga inserita
pub fn insert(table_type: &str, body: &Map<String, Value>) -> Result<Value, String> {
    with_store_mut(|store| {
        let mut row = Value::Object(body.clone());
        // Assicura un id se manca
        let has_id = row_get_ci(&row, "id").is_some()
            || row_get_ci(&row, "idservizio").is_some()
            || row_get_ci(&row, "IdAutomezzo").is_some()
            || row_get_ci(&row, "IdSocio").is_some()
            || row_get_ci(&row, "IdTratta").is_some();
        if !has_id {
            let nid = store.next_id_for(table_type);
            if let Some(obj) = row.as_object_mut() {
                obj.insert("id".to_string(), json!(nid));
            }
        } else if row_get_ci(&row, "id").is_none() {
            // Alcune tabelle usano id auto: assegna comunque
            if matches!(
                table_type,
                "telefoni"
                    | "email"
                    | "tesseramenti"
                    | "appunti"
                    | "appunti_destinatari"
                    | "appunti_risposte"
                    | "manutenzioni"
                    | "rifornimenti"
            ) {
                let nid = store.next_id_for(table_type);
                if let Some(obj) = row.as_object_mut() {
                    obj.insert("id".to_string(), json!(nid));
                }
            }
        }

        // Servizi: idservizio obbligatorio
        if table_type == "servizi" && row_get_ci(&row, "idservizio").is_none() {
            let nid = store.next_id_for("servizi_idservizio");
            if let Some(obj) = row.as_object_mut() {
                obj.insert("idservizio".to_string(), json!(nid));
            }
        }

        store
            .tables
            .entry(table_type.to_string())
            .or_default()
            .push(row.clone());
        row
    })
}

/// PATCH per filtro PostgREST
pub fn patch(table_type: &str, filter: &str, body: &Map<String, Value>) -> Result<usize, String> {
    with_store_mut(|store| {
        let rows = store.tables.entry(table_type.to_string()).or_default();
        let mut n = 0usize;
        for row in rows.iter_mut() {
            if row_matches_filter(row, Some(filter)) {
                if let Some(obj) = row.as_object_mut() {
                    for (k, v) in body {
                        // Aggiorna chiave esistente case-insensitive, altrimenti inserisci
                        if let Some(existing) = obj
                            .keys()
                            .find(|ek| ek.eq_ignore_ascii_case(k))
                            .cloned()
                        {
                            obj.insert(existing, v.clone());
                        } else {
                            obj.insert(k.clone(), v.clone());
                        }
                    }
                    n += 1;
                }
            }
        }
        n
    })
}

/// DELETE per filtro PostgREST
pub fn delete(table_type: &str, filter: &str) -> Result<usize, String> {
    with_store_mut(|store| {
        let rows = store.tables.entry(table_type.to_string()).or_default();
        let before = rows.len();
        rows.retain(|r| !row_matches_filter(r, Some(filter)));
        before - rows.len()
    })
}

/// UPSERT semplificato: se match filtro → patch, altrimenti insert
pub fn upsert(
    table_type: &str,
    filter: &str,
    body: &Map<String, Value>,
) -> Result<Value, String> {
    let updated = patch(table_type, filter, body)?;
    if updated > 0 {
        let rows = select(table_type, Some(filter), None, None)?;
        return rows
            .into_iter()
            .next()
            .ok_or_else(|| "Upsert DEMO: riga non trovata dopo patch".to_string());
    }
    insert(table_type, body)
}

fn oggi_iso() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn data_offset(giorni: i64) -> String {
    use chrono::{Duration, Local};
    (Local::now() + Duration::days(giorni))
        .format("%Y-%m-%d")
        .to_string()
}

fn seed_dati(store: &mut DemoStore) {
    let anno = chrono::Local::now().format("%Y").to_string();

    // ——— Lookup / impostazioni ———
    store.tables.insert(
        "tipologia_socio".into(),
        vec![
            json!({"id": 1, "TipologiaSocio": "ORDINARIO"}),
            json!({"id": 2, "TipologiaSocio": "VOLONTARIO"}),
            json!({"id": 3, "TipologiaSocio": "SOSTENITORE"}),
        ],
    );
    store.tables.insert(
        "richiedenti".into(),
        vec![
            json!({"id": 1, "Richiedente": "PRIVATO"}),
            json!({"id": 2, "Richiedente": "ASL"}),
            json!({"id": 3, "Richiedente": "COMUNE"}),
        ],
    );
    store.tables.insert(
        "tipo_pagamenti".into(),
        vec![
            json!({"id": 1, "TipoPagamento": "CONTANTI"}),
            json!({"id": 2, "TipoPagamento": "BONIFICO"}),
            json!({"id": 3, "TipoPagamento": "DONAZIONE"}),
        ],
    );
    store.tables.insert(
        "motivazioni_trasporto".into(),
        vec![
            json!({"id": 1, "Motivazione": "VISITA MEDICA"}),
            json!({"id": 2, "Motivazione": "DIALISI"}),
            json!({"id": 3, "Motivazione": "TERAPIA"}),
            json!({"id": 4, "Motivazione": "ACCOMPAGNAMENTO"}),
        ],
    );
    store.tables.insert(
        "stato_del_servizio".into(),
        vec![
            json!({"id": 1, "StatoServizio": "DA ESEGUIRE"}),
            json!({"id": 2, "StatoServizio": "ESEGUITO"}),
            json!({"id": 3, "StatoServizio": "COMPLETATO"}),
            json!({"id": 4, "StatoServizio": "ANNULLATO"}),
        ],
    );
    store.tables.insert(
        "dotazioni_mezzi".into(),
        vec![
            json!({"id": 1, "Dotazione": "STANDARD"}),
            json!({"id": 2, "Dotazione": "CARROZZINA"}),
            json!({"id": 3, "Dotazione": "SOLLEVATORE"}),
        ],
    );
    store.tables.insert(
        "mansioni".into(),
        vec![
            json!({"id": 1, "Mansione": "AUTISTA"}),
            json!({"id": 2, "Mansione": "ACCOMPAGNATORE"}),
        ],
    );
    store.tables.insert(
        "impostazioni".into(),
        vec![
            json!({"id": 1, "Chiave": "CostoAlKm", "Valore": "0.45"}),
            json!({"id": 2, "Chiave": "LimiteUltimiServiziPopup", "Valore": "20"}),
        ],
    );
    store.tables.insert(
        "tratte".into(),
        vec![
            json!({
                "id": 1, "IdTratta": 1,
                "Tratta_Comune": "Asti", "Tratta_Provincia": "AT",
                "Tratta_Localita": "Ospedale Cardinal Massaia",
                "Tratta_KmAr": 12.0, "Tratta_Pedaggio": 0.0
            }),
            json!({
                "id": 2, "IdTratta": 2,
                "Tratta_Comune": "Nizza Monferrato", "Tratta_Provincia": "AT",
                "Tratta_Localita": "Ospedale",
                "Tratta_KmAr": 40.0, "Tratta_Pedaggio": 0.0
            }),
        ],
    );

    // ——— 5 soci ———
    let soci = vec![
        ("1001", "ROSSI MARIO", "M", "RSSMRA50A01A182X", "0141123456", true),
        ("1002", "BIANCHI ANNA", "F", "BNCNNA55B41A182Y", "0141654321", false),
        ("1003", "VERDI GIUSEPPE", "M", "VRDGPP48C15A182Z", "3331112233", true),
        ("1004", "NERI LUCIA", "F", "NRELCU60D52A182W", "3334445566", false),
        ("1005", "GIALLO PAOLO", "M", "GLLPLA70E12A182V", "0141987654", true),
    ];

    let mut tesserati = Vec::new();
    let mut telefoni = Vec::new();
    let mut tesseramenti = Vec::new();
    for (i, (idsocio, nome, sesso, cf, tel, operatore)) in soci.into_iter().enumerate() {
        let id = (i + 1) as u64;
        tesserati.push(json!({
            "id": id,
            "IdSocio": idsocio,
            "NominativoSocio": nome,
            "CodiceFiscale": cf,
            "Sesso": sesso,
            "Nascita_Comune": "Asti",
            "Nascita_Data": "1950-01-15",
            "Residenza_Indirizzo": "Via Roma",
            "Residenza_Civico": format!("{}", 10 + i),
            "CAP": "14100",
            "Residenza_Comune": "Asti",
            "Residenza_Provincia": "AT",
            "Telefono": tel,
            "TipologiaSocio": if operatore { "VOLONTARIO" } else { "ORDINARIO" },
            "Operatore": operatore,
            "Attivo": true,
            "Archiviato": false,
            "Archiviazione": false,
            "Disponibilita": if operatore { "SI" } else { "" },
            "NoteAggiuntive": "Dato DEMO",
            "Tesseramento_Anno": anno,
            "Tesseramento_Numero": format!("{}", 1000 + i),
            "Tesseramento_Data": format!("{}-01-15", anno)
        }));
        telefoni.push(json!({
            "id": id,
            "IdSocio": idsocio,
            "Telefono": tel,
            "Riferimento": "Principale",
            "Principale": true,
            "OrdineUtilizzo": "1",
            "Note": ""
        }));
        tesseramenti.push(json!({
            "id": id,
            "IdSocio": idsocio,
            "Anno": anno,
            "Tessera_Numero": format!("{}", 1000 + i),
            "DataTesseramento": format!("{}-01-15", anno),
            "TipologiaSocio": if operatore { "VOLONTARIO" } else { "ORDINARIO" },
            "Quota": "25",
            "Note": "DEMO"
        }));
    }
    store.tables.insert("tesserati".into(), tesserati);
    store.tables.insert("telefoni".into(), telefoni);
    store.tables.insert("email".into(), vec![]);
    store.tables.insert("tesseramenti".into(), tesseramenti);

    // ——— 3 mezzi ———
    store.tables.insert(
        "automezzi".into(),
        vec![
            json!({
                "id": 1, "IdAutomezzo": 1, "Numero_Mezzo": "1",
                "Marca": "FIAT", "Modello": "DOBLO", "Targa": "AB123CD",
                "Dotazione": "CARROZZINA", "ColoreMezzo": "BIANCO",
                "Scadenza_ZTL": format!("{}-12-31", anno),
                "Scadenza_Assicurazione": format!("{}-06-30", anno),
                "Scadenza_Revisione": format!("{}-04-30", anno),
                "Scadenza_Bollo": format!("{}-03-31", anno),
                "InServizio": true, "Note_mezzo": "Mezzo DEMO 1"
            }),
            json!({
                "id": 2, "IdAutomezzo": 2, "Numero_Mezzo": "2",
                "Marca": "FIAT", "Modello": "PANDA", "Targa": "EF456GH",
                "Dotazione": "STANDARD", "ColoreMezzo": "BLU",
                "Scadenza_ZTL": format!("{}-12-31", anno),
                "Scadenza_Assicurazione": format!("{}-08-15", anno),
                "Scadenza_Revisione": format!("{}-09-15", anno),
                "Scadenza_Bollo": format!("{}-05-31", anno),
                "InServizio": true, "Note_mezzo": "Mezzo DEMO 2"
            }),
            json!({
                "id": 3, "IdAutomezzo": 3, "Numero_Mezzo": "3",
                "Marca": "RENAULT", "Modello": "KANGOO", "Targa": "IJ789KL",
                "Dotazione": "SOLLEVATORE", "ColoreMezzo": "GRIGIO",
                "Scadenza_ZTL": format!("{}-12-31", anno),
                "Scadenza_Assicurazione": format!("{}-11-20", anno),
                "Scadenza_Revisione": format!("{}-12-20", anno),
                "Scadenza_Bollo": format!("{}-09-30", anno),
                "InServizio": true, "Note_mezzo": "Mezzo DEMO 3"
            }),
        ],
    );

    // ——— 10 servizi (alcuni oggi / prossimi giorni per la Home) ———
    // Stati: DA ESEGUIRE | ESEGUITO | COMPLETATO | ANNULLATO
    let servizi_seed: Vec<(u64, i64, &str, &str, &str, &str, &str, &str, &str)> = vec![
        (1, 0, "08:30", "1001", "ROSSI MARIO", "1", "VISITA MEDICA", "DA ESEGUIRE", "PRIVATO"),
        (2, 0, "10:00", "1002", "BIANCHI ANNA", "2", "DIALISI", "DA ESEGUIRE", "ASL"),
        (3, 0, "14:30", "1003", "VERDI GIUSEPPE", "3", "TERAPIA", "ESEGUITO", "PRIVATO"),
        (4, 1, "09:00", "1004", "NERI LUCIA", "1", "VISITA MEDICA", "DA ESEGUIRE", "COMUNE"),
        (5, 1, "11:15", "1005", "GIALLO PAOLO", "2", "ACCOMPAGNAMENTO", "DA ESEGUIRE", "PRIVATO"),
        (6, 2, "08:00", "1001", "ROSSI MARIO", "3", "DIALISI", "ANNULLATO", "ASL"),
        (7, -1, "09:30", "1002", "BIANCHI ANNA", "1", "VISITA MEDICA", "ESEGUITO", "PRIVATO"),
        (8, -1, "15:00", "1003", "VERDI GIUSEPPE", "2", "TERAPIA", "COMPLETATO", "ASL"),
        (9, -2, "10:45", "1004", "NERI LUCIA", "3", "ACCOMPAGNAMENTO", "COMPLETATO", "PRIVATO"),
        (10, -3, "07:45", "1005", "GIALLO PAOLO", "1", "DIALISI", "ESEGUITO", "ASL"),
    ];

    let mut servizi = Vec::new();
    let mut fogli = Vec::new();
    for (id, offset, ora, idsocio, nome, mezzo, motiv, stato, rich) in servizi_seed {
        let data = if offset == 0 {
            oggi_iso()
        } else {
            data_offset(offset)
        };
        // ESEGUITO / COMPLETATO: hanno km e fogli; ANNULLATO e DA ESEGUIRE no
        let fatto = stato == "ESEGUITO" || stato == "COMPLETATO";
        let incassato = if fatto {
            if id % 2 == 0 {
                "INCASSATO"
            } else {
                "DA INCASSARE"
            }
        } else {
            ""
        };
        let km_partenza = 45000u64 + id * 20;
        let km_arrivo = km_partenza + 12;
        // Costruito a mano: evita limite ricorsione della macro json!
        let mut m = Map::new();
        m.insert("id".into(), json!(id));
        m.insert("idservizio".into(), json!(id));
        m.insert("Prelievo_Data".into(), json!(data));
        m.insert("Prelievo_Ora".into(), json!(ora));
        m.insert("Prelievo_Comune".into(), json!("Asti"));
        m.insert(
            "Prelievo_Indirizzo".into(),
            json!(format!("Via Roma {}", 10 + id)),
        );
        m.insert("Prelievo_Note".into(), json!("DEMO"));
        m.insert("IdSocio".into(), json!(idsocio));
        m.insert("Trasportato".into(), json!(nome));
        m.insert("Sollevatore".into(), json!(false));
        m.insert("Standard".into(), json!(true));
        m.insert("Carrozzina".into(), json!(mezzo == "1" || mezzo == "3"));
        m.insert("Richiedente".into(), json!(rich));
        m.insert("Motivazione".into(), json!(motiv));
        m.insert("Destinazione_Data".into(), json!(data));
        m.insert("Destinazione_Ora".into(), json!("10:00"));
        m.insert("Destinazione_Comune".into(), json!("Asti"));
        m.insert(
            "Destinazione_Indirizzo".into(),
            json!("Ospedale Cardinal Massaia"),
        );
        m.insert("Destinazione_Note".into(), json!(""));
        m.insert(
            "Donazioni".into(),
            json!(if fatto { "15.00" } else { "" }),
        );
        m.insert("Incassato".into(), json!(incassato));
        m.insert(
            "TipoPagamento".into(),
            json!(if fatto {
                if id % 2 == 0 {
                    "CONTANTI"
                } else {
                    "BONIFICO"
                }
            } else {
                ""
            }),
        );
        m.insert("Oper".into(), json!("ROSSI MARIO"));
        m.insert("IdOperatore".into(), json!("1001"));
        m.insert("Accompagnatore".into(), json!(""));
        m.insert("Mezzo".into(), json!(mezzo));
        m.insert("Km".into(), json!(if fatto { "12" } else { "" }));
        m.insert(
            "Km_uscita".into(),
            json!(if fatto {
                km_partenza.to_string()
            } else {
                String::new()
            }),
        );
        m.insert(
            "Km_rientro".into(),
            json!(if fatto {
                km_arrivo.to_string()
            } else {
                String::new()
            }),
        );
        m.insert("Tempo".into(), json!(if fatto { "00:45" } else { "" }));
        m.insert(
            "Bonifico_Data".into(),
            json!(if fatto && id % 2 != 0 {
                data.clone()
            } else {
                String::new()
            }),
        );
        m.insert(
            "Ricevuta_Data".into(),
            json!(if fatto && id % 2 == 0 {
                data.clone()
            } else {
                String::new()
            }),
        );
        m.insert(
            "Ricevuta_numero".into(),
            json!(if fatto && id % 2 == 0 {
                format!("R-{}", 100 + id)
            } else {
                String::new()
            }),
        );
        m.insert("StatoServizio".into(), json!(stato));
        m.insert(
            "NoteFineServizio".into(),
            json!(if fatto {
                "OK"
            } else if stato == "ANNULLATO" {
                "Annullato DEMO"
            } else {
                ""
            }),
        );
        m.insert("Archiviazione".into(), json!(false));
        m.insert("PagamentoCumulativo".into(), json!(false));
        m.insert("PagamentoCumulativo_Rif".into(), json!(""));
        m.insert("PagamentoCumulativo_Gruppo".into(), json!(""));
        m.insert("PagamentoCumulativo_Numero".into(), json!(0));
        m.insert("CreatoDa".into(), json!("DEMO"));
        m.insert("ModificatoDa".into(), json!("DEMO"));
        m.insert("created_at".into(), json!(format!("{}T08:00:00", data)));
        m.insert("update_at".into(), json!(format!("{}T08:00:00", data)));
        servizi.push(Value::Object(m));

        // Fogli di viaggio: una riga per servizi ESEGUITO / COMPLETATO
        if fatto {
            let mut f = Map::new();
            f.insert("id".into(), json!(id));
            f.insert("Data".into(), json!(data));
            f.insert("Mezzo".into(), json!(mezzo));
            f.insert("Operatore".into(), json!("ROSSI MARIO"));
            f.insert("Trasportato".into(), json!(nome));
            f.insert(
                "Partenza".into(),
                json!(format!("Asti - Via Roma {}", 10 + id)),
            );
            f.insert(
                "Destinazione".into(),
                json!("Asti - Ospedale Cardinal Massaia"),
            );
            f.insert("Motivazione".into(), json!(motiv));
            f.insert("Km_Partenza".into(), json!(km_partenza));
            f.insert("Km_Arrivo".into(), json!(km_arrivo));
            f.insert("Km".into(), json!(12));
            f.insert("Note_Finali".into(), json!("Foglio DEMO"));
            fogli.push(Value::Object(f));
        }
    }
    store.tables.insert("servizi".into(), servizi);
    store.next_id.insert("servizi_idservizio".into(), 10);

    store.tables.insert("manutenzioni".into(), vec![]);
    store.tables.insert("rifornimenti".into(), vec![]);
    store.tables.insert("fogli_di_viaggio".into(), fogli);
    store.tables.insert("appunti".into(), vec![]);
    store.tables.insert("appunti_destinatari".into(), vec![]);
    store.tables.insert("appunti_risposte".into(), vec![]);
    store.tables.insert(
        "user_permissions".into(),
        vec![json!({
            "user_id": "demo-user-id",
            "username": "DEMO",
            "email": "demo@local",
            "is_admin": true,
            "programma": true,
            "calendario": true,
            "protondrive": false,
            "sidebar_menu": {}
        })],
    );
    store.tables.insert("motorizzazioni".into(), vec![]);
    store.tables.insert("tipo_socio".into(), store.tables.get("tipologia_socio").cloned().unwrap_or_default());

    store.next_id.insert("tesserati".into(), 5);
    store.next_id.insert("automezzi".into(), 3);
    store.next_id.insert("telefoni".into(), 5);
    store.next_id.insert("tesseramenti".into(), 5);
}
