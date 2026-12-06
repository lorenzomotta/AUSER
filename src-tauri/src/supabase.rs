// Modulo per l'integrazione con Supabase
use serde::{Deserialize, Serialize};
use serde_json::Value;
use chrono::NaiveTime;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupabaseTablesConfig {
    pub tesserati: String,
    pub servizi: String,
    pub automezzi: String,
    pub dotazioni_mezzi: String,
    pub impostazioni: String,
    pub motivazioni_trasporto: String,
    pub motorizzazioni: String,
    pub richiedenti: String,
    pub stato_del_servizio: String,
    pub telefoni: String,
    pub email: String,
    pub tipo_pagamenti: String,
    pub tipo_socio: String,
    pub tipologia_socio: String,
    pub tratte: String,
    pub user_permissions: String,
    /// Storico annuale tesseramenti (più righe per IdSocio)
    pub tesseramenti: String,
    /// Mansioni operatore (caselle in anagrafica socio)
    pub mansioni: String,
    /// Appunti personali agenda (per user_id)
    pub appunti: String,
    /// Destinatari appunti condivisi
    pub appunti_destinatari: String,
    /// Risposte / chat sugli appunti
    pub appunti_risposte: String,
    /// Manutenzioni programmate mezzi
    pub manutenzioni: String,
    /// Vista fogli di viaggio (letta da Servizi_supa)
    #[serde(default = "default_fogli_di_viaggio")]
    pub fogli_di_viaggio: String,
    /// Rifornimenti mezzi
    #[serde(default = "default_rifornimenti")]
    pub rifornimenti: String,
}

fn default_fogli_di_viaggio() -> String {
    "FogliDiViaggio".to_string()
}

fn default_rifornimenti() -> String {
    "Rifornimenti".to_string()
}

impl SupabaseTablesConfig {
    pub fn table_name(&self, table_type: &str) -> Option<&str> {
        match table_type {
            "tesserati" => Some(&self.tesserati),
            "servizi" => Some(&self.servizi),
            "automezzi" => Some(&self.automezzi),
            "dotazioni_mezzi" => Some(&self.dotazioni_mezzi),
            "impostazioni" => Some(&self.impostazioni),
            "motivazioni_trasporto" => Some(&self.motivazioni_trasporto),
            "motorizzazioni" => Some(&self.motorizzazioni),
            "richiedenti" => Some(&self.richiedenti),
            "stato_del_servizio" => Some(&self.stato_del_servizio),
            "telefoni" => Some(&self.telefoni),
            "email" => Some(&self.email),
            "tipo_pagamenti" => Some(&self.tipo_pagamenti),
            "tipo_socio" => Some(&self.tipo_socio),
            "tipologia_socio" => Some(&self.tipologia_socio),
            "tratte" => Some(&self.tratte),
            "user_permissions" => Some(&self.user_permissions),
            "tesseramenti" => Some(&self.tesseramenti),
            "mansioni" => Some(&self.mansioni),
            "appunti" => Some(&self.appunti),
            "appunti_destinatari" => Some(&self.appunti_destinatari),
            "appunti_risposte" => Some(&self.appunti_risposte),
            "manutenzioni" => Some(&self.manutenzioni),
            "fogli_di_viaggio" => Some(&self.fogli_di_viaggio),
            "rifornimenti" => Some(&self.rifornimenti),
            _ => None,
        }
    }
}

fn totale_da_content_range(header: &str, righe: usize, offset: usize) -> u64 {
    if let Some(slash) = header.rfind('/') {
        let dopo = header[slash + 1..].trim();
        if let Ok(n) = dopo.parse::<u64>() {
            return n;
        }
    }
    (offset + righe) as u64
}

fn parse_order_spec(order: &str) -> Option<(String, bool)> {
    let first = order.split(',').next()?.trim();
    let mut parts = first.split('.');
    let col = parts.next()?.trim();
    if col.is_empty() {
        return None;
    }
    let dir = parts.next().unwrap_or("asc").trim().to_ascii_lowercase();
    Some((col.to_string(), dir != "desc"))
}

fn json_simple(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

fn row_identity(row: &Value) -> String {
    let Some(obj) = row.as_object() else {
        return row.to_string();
    };
    for wanted in [
        "idservizio",
        "IdServizio",
        "id",
        "IdSocio",
        "idsocio",
        "IdTratta",
        "idtratta",
    ] {
        let wanted_l = wanted.to_lowercase();
        if let Some((_, val)) = obj.iter().find(|(k, _)| k.to_lowercase() == wanted_l) {
            let s = json_simple(val);
            if !s.is_empty() {
                return format!("{}:{}", wanted_l, s);
            }
        }
    }
    row.to_string()
}

fn json_col_filter_value(row: &Value, col: &str) -> Option<String> {
    let obj = row.as_object()?;
    let col_l = col.to_lowercase();
    let val = obj
        .iter()
        .find(|(k, _)| k.to_lowercase() == col_l)
        .map(|(_, v)| v)?;
    match val {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else {
                n.as_f64().map(|f| {
                    if f.fract() == 0.0 {
                        (f as i64).to_string()
                    } else {
                        f.to_string()
                    }
                })
            }
        }
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            if t.parse::<i64>().is_ok() {
                Some(t.to_string())
            } else {
                Some(format!("\"{}\"", t.replace('"', "")))
            }
        }
        _ => {
            let s = json_simple(val);
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupabaseConfig {
    pub url: String,
    pub anon_key: String,
    pub tables: SupabaseTablesConfig,
}

pub struct SupabaseClient {
    pub config: SupabaseConfig,
    http: reqwest::Client,
}

impl SupabaseClient {
    pub fn new(config: SupabaseConfig) -> Self {
        Self {
            config,
            http: reqwest::Client::new(),
        }
    }

    fn apply_auth_headers(
        &self,
        request: reqwest::RequestBuilder,
    ) -> reqwest::RequestBuilder {
        let key = &self.config.anon_key;
        let request = request.header("apikey", key);
        // Chiavi legacy JWT (eyJ...): servono apikey + Authorization Bearer
        // Chiavi nuove publishable (sb_publishable_...): solo apikey
        if key.starts_with("eyJ") {
            request.header("Authorization", format!("Bearer {}", key))
        } else {
            request
        }
    }

    /// Legge tutte le righe da una tabella Supabase, con paginazione automatica.
    /// PostgREST limita di default a 1000 righe per richiesta.
    /// Con `order` usa keyset (`colonna=gt.ultimo`) perché alcuni server ignorano `offset`
    /// e restituiscono sempre solo la prima pagina.
    pub async fn fetch_table(
        &self,
        table_type: &str,
        filter: Option<&str>,
        columns: Option<&str>,
        order: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        if crate::demo::is_active() {
            return crate::demo::select(table_type, filter, columns, order);
        }
        const PAGE_SIZE: usize = 1000;
        const MAX_PAGES: usize = 100;

        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tipo tabella Supabase sconosciuto: {}", table_type))?;

        let base = self.config.url.trim_end_matches('/');
        let select_cols = columns.unwrap_or("*");
        let order_info = order.and_then(parse_order_spec);

        let mut all_rows: Vec<Value> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut keyset_cursor: Option<String> = None;
        let mut offset: usize = 0;

        for page in 1..=MAX_PAGES {
            let mut url = format!("{}/rest/v1/{}?select={}", base, table_name, select_cols);

            let mut page_filter = filter.map(|s| s.to_string());
            if let (Some((col, ascending)), Some(cursor)) =
                (order_info.as_ref(), keyset_cursor.as_ref())
            {
                if !cursor.is_empty() {
                    let op = if *ascending { "gt" } else { "lt" };
                    let extra = format!("{}={}.{}", col, op, cursor);
                    page_filter = Some(match page_filter {
                        Some(f) if !f.is_empty() => format!("{}&{}", f, extra),
                        _ => extra,
                    });
                }
            }

            if let Some(f) = page_filter.as_deref() {
                if !f.is_empty() {
                    url.push('&');
                    url.push_str(f);
                }
            }
            if let Some(o) = order {
                url.push_str("&order=");
                url.push_str(o);
            }
            url.push_str(&format!("&limit={}", PAGE_SIZE));

            let mut request = self.http.get(&url).header("Content-Type", "application/json");

            if order_info.is_none() {
                url.push_str(&format!("&offset={}", offset));
                let range_end = offset + PAGE_SIZE - 1;
                request = self
                    .http
                    .get(&url)
                    .header("Content-Type", "application/json")
                    .header("Range-Unit", "items")
                    .header("Range", format!("{}-{}", offset, range_end));
            }

            println!(
                "📡 Supabase GET [{} → {}] pagina {} (righe già {}): {}",
                table_type,
                table_name,
                page,
                all_rows.len(),
                url
            );

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase: {}", e))?;

            if !response.status().is_success() {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(format!("Errore Supabase HTTP {}: {}", status, body));
            }

            if let Some(content_range) = response.headers().get("content-range") {
                if let Ok(cr) = content_range.to_str() {
                    println!("  Content-Range: {}", cr);
                }
            }

            let batch: Vec<Value> = response
                .json()
                .await
                .map_err(|e| format!("Errore parsing risposta Supabase: {}", e))?;

            let batch_len = batch.len();
            let last_order_value = batch.last().and_then(|row| {
                order_info
                    .as_ref()
                    .and_then(|(col, _)| json_col_filter_value(row, col))
            });

            let mut new_in_page = 0usize;
            for row in batch {
                if seen_ids.insert(row_identity(&row)) {
                    all_rows.push(row);
                    new_in_page += 1;
                }
            }

            if batch_len < PAGE_SIZE {
                break;
            }

            if order_info.is_none() {
                println!(
                    "  ⚠️ Supabase [{}]: pagina piena senza order — rischio righe mancanti/duplicate",
                    table_type
                );
                offset += PAGE_SIZE;
                if new_in_page == 0 {
                    println!(
                        "  ⚠️ Supabase [{}]: pagina {} solo duplicati, continuo con offset",
                        table_type, page
                    );
                }
                continue;
            }

            let Some(v) = last_order_value else {
                println!(
                    "  ⚠️ Supabase [{}]: pagina piena ma colonna order non letta — stop",
                    table_type
                );
                break;
            };
            if keyset_cursor.as_ref() == Some(&v) {
                println!(
                    "  ⚠️ Supabase [{}]: cursore keyset non avanzato ({}) — stop",
                    table_type, v
                );
                break;
            }
            keyset_cursor = Some(v);
            if new_in_page == 0 {
                println!(
                    "  ⚠️ Supabase [{}]: pagina {} solo duplicati, continuo con keyset",
                    table_type, page
                );
            }
        }

        if all_rows.len() >= PAGE_SIZE * MAX_PAGES {
            println!(
                "⚠️ Supabase [{}]: raggiunto limite massimo {} righe",
                table_type,
                all_rows.len()
            );
        }

        println!(
            "✓ Supabase [{}]: {} righe totali ricevute",
            table_type,
            all_rows.len()
        );

        if all_rows.is_empty() {
            println!("  ⚠️ 0 righe — verifica: dati in tabella, RLS policy, o nome tabella");
        } else if let Some(first) = all_rows.first() {
            if let Some(obj) = first.as_object() {
                let mut keys: Vec<&String> = obj.keys().collect();
                keys.sort();
                println!(
                    "  📋 Colonne prima riga ({}): {:?}",
                    keys.len(),
                    keys.iter().take(8).map(|k| k.as_str()).collect::<Vec<_>>()
                );
            }
        }

        Ok(all_rows)
    }

    pub async fn fetch_tesserati(
        &self,
        filter: Option<&str>,
        columns: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table("tesserati", filter, columns, Some("IdSocio.asc"))
            .await
    }

    pub async fn fetch_automezzi(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("automezzi", filter, None, None).await
    }

    pub async fn fetch_tratte(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("tratte", filter, None, Some("IdTratta.asc"))
            .await
    }

    pub async fn fetch_user_permissions(
        &self,
        filter: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table("user_permissions", filter, None, None)
            .await
    }

    fn apply_service_headers(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let key = &self.config.anon_key;
        request
            .header("apikey", key)
            .header("Authorization", format!("Bearer {}", key))
    }

    /// Aggiorna i permessi di un utente (PATCH su user_id)
    pub async fn patch_user_permissions(
        &self,
        user_id: &str,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }
        if crate::demo::is_active() {
            let filtro = format!("user_id=eq.{}", user_id);
            crate::demo::patch("user_permissions", &filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.user_permissions;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}?user_id=eq.{}", base, table_name, user_id);

        println!(
            "📡 Supabase PATCH [user_permissions → {}] user_id={} body={:?}",
            table_name, user_id, body
        );

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);

        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione PATCH user_permissions: {}", e))?;

        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!(
                "Errore PATCH user_permissions ({}): {}",
                status, text
            ));
        }

        // return=representation: se 0 righe, il filtro non ha trovato l'utente
        let trimmed = text.trim();
        if trimmed.is_empty() || trimmed == "[]" || trimmed == "null" {
            return Err(format!(
                "Nessuna riga aggiornata in user_permissions per user_id={}",
                user_id
            ));
        }

        println!("✓ PATCH user_permissions ok: {}", trimmed);
        Ok(())
    }

    /// Elimina una riga in user_permissions
    pub async fn delete_user_permissions(&self, user_id: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("user_id=eq.{}", user_id);
            crate::demo::delete("user_permissions", &filtro)?;
            return Ok(());
        }
        let table_name = &self.config.tables.user_permissions;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?user_id=eq.{}",
            base,
            table_name,
            user_id.trim()
        );

        println!(
            "📡 Supabase DELETE [user_permissions → {}] user_id={}",
            table_name, user_id
        );

        let request = self.http.delete(&url);
        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione DELETE user_permissions: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore DELETE user_permissions ({}): {}",
            status, err_body
        ))
    }

    /// Inserisce una riga in user_permissions
    pub async fn insert_user_permissions(&self, body: &Value) -> Result<(), String> {
        if crate::demo::is_active() {
            if let Some(map) = body.as_object() {
                crate::demo::insert("user_permissions", map)?;
            }
            return Ok(());
        }
        let table_name = &self.config.tables.user_permissions;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        println!("📡 Supabase POST [user_permissions → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);

        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione POST user_permissions: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore POST user_permissions ({}): {}",
            status, err_body
        ))
    }

    /// Inserisce o aggiorna i permessi (gestisce utente già presente)
    pub async fn upsert_user_permissions(
        &self,
        user_id: &str,
        body: &Value,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("user_id=eq.{}", user_id);
            if let Some(map) = body.as_object() {
                crate::demo::upsert("user_permissions", &filtro, map)?;
            }
            return Ok(());
        }
        match self.insert_user_permissions(body).await {
            Ok(()) => Ok(()),
            Err(e) if e.contains("409") || e.contains("23505") || e.contains("duplicate") => {
                println!(
                    "ℹ️ user_permissions già presente per {}: aggiorno (upsert)",
                    user_id
                );
                let mut map = serde_json::Map::new();
                if let Some(obj) = body.as_object() {
                    for (k, v) in obj {
                        if k != "user_id" {
                            map.insert(k.clone(), v.clone());
                        }
                    }
                }
                self.patch_user_permissions(user_id, &map).await
            }
            Err(e) => Err(e),
        }
    }

    /// Cerca user_id Auth per email (Admin API)
    pub async fn admin_find_user_id_by_email(&self, email: &str) -> Result<Option<String>, String> {
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/auth/v1/admin/users?page=1&per_page=200",
            base
        );

        println!("📡 Supabase Auth Admin GET users (cerca email)");

        let request = self.http.get(&url);
        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Auth Admin list: {}", e))?;

        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("Errore lista utenti Auth ({}): {}", status, text));
        }

        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| format!("Risposta lista Auth non valida: {} — {}", e, text))?;

        let users = parsed
            .get("users")
            .and_then(|u| u.as_array())
            .cloned()
            .unwrap_or_default();

        let email_lc = email.trim().to_lowercase();
        for u in users {
            let em = u
                .get("email")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            if em == email_lc {
                if let Some(id) = u.get("id").and_then(|v| v.as_str()) {
                    return Ok(Some(id.to_string()));
                }
            }
        }
        Ok(None)
    }

    /// Crea utente Auth (Admin API) e restituisce l'id.
    /// Se l'email esiste già, restituisce l'id esistente e aggiorna la password.
    pub async fn admin_ensure_auth_user(
        &self,
        email: &str,
        password: &str,
    ) -> Result<(String, bool), String> {
        match self.admin_create_auth_user(email, password).await {
            Ok(id) => Ok((id, true)),
            Err(e) => {
                let low = e.to_lowercase();
                if low.contains("already")
                    || low.contains("registered")
                    || low.contains("exists")
                    || low.contains("422")
                    || low.contains("user_already")
                {
                    let existing = self
                        .admin_find_user_id_by_email(email)
                        .await?
                        .ok_or_else(|| {
                            format!(
                                "Email già registrata in Auth, ma utente non trovato in elenco: {}",
                                e
                            )
                        })?;
                    self.admin_update_auth_password(&existing, password)
                        .await?;
                    Ok((existing, false))
                } else {
                    Err(e)
                }
            }
        }
    }

    /// Crea utente Auth (Admin API) e restituisce l'id
    pub async fn admin_create_auth_user(
        &self,
        email: &str,
        password: &str,
    ) -> Result<String, String> {
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/auth/v1/admin/users", base);
        let body = serde_json::json!({
            "email": email,
            "password": password,
            "email_confirm": true
        });

        println!("📡 Supabase Auth Admin POST users email={}", email);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .json(&body);

        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Auth Admin create: {}", e))?;

        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("Errore creazione utente Auth ({}): {}", status, text));
        }

        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| format!("Risposta Auth non valida: {} — {}", e, text))?;
        let id = parsed
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if id.is_empty() {
            return Err(format!("Auth non ha restituito id utente: {}", text));
        }
        Ok(id)
    }

    /// Imposta password e/o username (user_metadata) utente Auth (Admin API)
    pub async fn admin_update_auth_user(
        &self,
        user_id: &str,
        password: Option<&str>,
        username: Option<&str>,
    ) -> Result<(), String> {
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/auth/v1/admin/users/{}", base, user_id);

        let mut body = serde_json::Map::new();
        if let Some(p) = password {
            let t = p.trim();
            if !t.is_empty() {
                body.insert("password".to_string(), serde_json::json!(t));
            }
        }
        if let Some(u) = username {
            let t = u.trim();
            if !t.is_empty() {
                body.insert(
                    "user_metadata".to_string(),
                    serde_json::json!({ "username": t, "full_name": t }),
                );
            }
        }
        if body.is_empty() {
            return Ok(());
        }

        println!(
            "📡 Supabase Auth Admin PUT user_id={} keys={:?}",
            user_id,
            body.keys().collect::<Vec<_>>()
        );

        let request = self
            .http
            .put(&url)
            .header("Content-Type", "application/json")
            .json(&body);

        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Auth Admin update: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore aggiornamento utente Auth ({}): {}",
            status, err_body
        ))
    }

    /// Elimina utente Auth (Admin API)
    pub async fn admin_delete_auth_user(&self, user_id: &str) -> Result<(), String> {
        let uid = user_id.trim();
        if uid.is_empty() {
            return Err("user_id mancante per eliminazione Auth".to_string());
        }

        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/auth/v1/admin/users/{}", base, uid);

        println!("📡 Supabase Auth Admin DELETE user_id={}", uid);

        let request = self.http.delete(&url);
        let response = self
            .apply_service_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Auth Admin delete: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore eliminazione utente Auth ({}): {}",
            status, err_body
        ))
    }

    /// Imposta password utente Auth (Admin API)
    pub async fn admin_update_auth_password(
        &self,
        user_id: &str,
        password: &str,
    ) -> Result<(), String> {
        self.admin_update_auth_user(user_id, Some(password), None)
            .await
    }

    pub async fn fetch_impostazioni(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("impostazioni", filter, None, Some("Impostazione.asc"))
            .await
    }

    /// Aggiorna un'impostazione per id (PATCH PostgREST)
    pub async fn patch_impostazione(
        &self,
        id: &str,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", id);
            crate::demo::patch("impostazioni", &filtro, body)?;
            return Ok(());
        }
        let id = id.trim();
        if id.is_empty() {
            return Err("Id impostazione mancante".to_string());
        }

        let table_name = &self.config.tables.impostazioni;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["id", "Id", "ID"] {
            let url = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id
            );

            println!(
                "📡 Supabase PATCH [impostazioni → {}] {}={} body={:?}",
                table_name, id_col, id, body
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=minimal")
                .json(body);

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH impostazioni: {}", e))?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile aggiornare impostazione id={}", id)
        }))
    }

    pub async fn fetch_dotazioni_mezzi(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("dotazioni_mezzi", filter, None, Some("Dotazione.asc"))
            .await
    }

    /// Inserisce una nuova dotazione nella tabella DotazioniMezzi_supa
    pub async fn insert_dotazione_mezzo(&self, dotazione: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let mut map = serde_json::Map::new();
            map.insert("Dotazione".into(), serde_json::Value::String(dotazione.to_string()));
            crate::demo::insert("dotazioni_mezzi", &map)?;
            return Ok(());
        }
        let table_name = &self.config.tables.dotazioni_mezzi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        let body = serde_json::json!({ "Dotazione": dotazione });

        println!(
            "📡 Supabase POST [dotazioni_mezzi → {}] Dotazione='{}'",
            table_name, dotazione
        );

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(&body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST dotazioni_mezzi: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase POST dotazioni_mezzi HTTP {}: {}",
            status, err_body
        ))
    }

    pub async fn fetch_tipologie_socio(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("tipo_socio", filter, None, None).await
    }

    pub async fn fetch_richiedenti(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("richiedenti", filter, None, None).await
    }

    pub async fn fetch_tipi_pagamento(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("tipo_pagamenti", filter, None, None).await
    }

    pub async fn fetch_motivazioni_trasporto(
        &self,
        filter: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table("motivazioni_trasporto", filter, None, None)
            .await
    }

    pub async fn fetch_mansioni(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("mansioni", filter, None, None).await
    }

    /// Inserisce una riga completa in Mansioni_supa (Mansione, Codice, Ordine)
    pub async fn insert_mansione(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            crate::demo::insert("mansioni", body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.mansioni;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        println!("📡 Supabase POST [mansioni → {}] body={:?}", table_name, body);
        self.post_lookup_row(&url, body, "mansioni").await
    }

    pub async fn fetch_stati_del_servizio(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table("stato_del_servizio", filter, None, Some("id.asc"))
            .await
    }

    /// Inserisce una nuova tipologia in TipoSocio_supa
    pub async fn insert_tipologia_socio(&self, tipologia: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let mut map = serde_json::Map::new();
            map.insert("TipologiaSocio".into(), serde_json::Value::String(tipologia.to_string()));
            crate::demo::insert("tipologia_socio", &map)?;
            return Ok(());
        }
        let table_name = &self.config.tables.tipo_socio;
        let template_rows = self.fetch_tipologie_socio(None).await.unwrap_or_default();
        let column_key = template_rows
            .first()
            .and_then(resolve_tipologia_lookup_column)
            .unwrap_or_else(|| "TipologiaSocio".to_string());

        let mut body = serde_json::Map::new();
        body.insert(column_key.clone(), serde_json::json!(tipologia));

        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        println!(
            "📡 Supabase POST [tipo_socio → {}] {}='{}'",
            table_name, column_key, tipologia
        );

        self.post_lookup_row(&url, &body, "tipologia").await
    }

    /// Inserisce una riga testo in una tabella lookup (richiedenti, tipo_socio, …)
    pub async fn insert_lookup_text(
        &self,
        table_type: &str,
        column_key: &str,
        value: &str,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            let mut map = serde_json::Map::new();
            map.insert(column_key.to_string(), serde_json::Value::String(value.to_string()));
            crate::demo::insert(table_type, &map)?;
            return Ok(());
        }
        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella lookup sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        let mut body = serde_json::Map::new();
        body.insert(column_key.to_string(), serde_json::json!(value));

        println!(
            "📡 Supabase POST [lookup {} → {}] {}='{}'",
            table_type, table_name, column_key, value
        );

        self.post_lookup_row(&url, &body, table_type).await
    }

    /// Aggiorna una riga lookup per id
    pub async fn patch_lookup_by_id(
        &self,
        table_type: &str,
        id: &str,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", id);
            crate::demo::patch(table_type, &filtro, body)?;
            return Ok(());
        }
        let id = id.trim();
        if id.is_empty() {
            return Err("Id riga lookup mancante".to_string());
        }

        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella lookup sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["id", "Id", "ID"] {
            let url = format!("{}/rest/v1/{}?{}=eq.{}", base, table_name, id_col, id);

            println!(
                "📡 Supabase PATCH [lookup {} → {}] {}={} body={:?}",
                table_type, table_name, id_col, id, body
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=minimal")
                .json(body);

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| {
                    format!(
                        "Errore connessione Supabase PATCH {}: {}",
                        table_type, e
                    )
                })?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile aggiornare {} id={}", table_type, id)
        }))
    }

    /// Elimina una riga lookup per id
    pub async fn delete_lookup_by_id(&self, table_type: &str, id: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", id);
            crate::demo::delete(table_type, &filtro)?;
            return Ok(());
        }
        let id = id.trim();
        if id.is_empty() {
            return Err("Id riga lookup mancante".to_string());
        }

        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella lookup sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["id", "Id", "ID"] {
            let url = format!("{}/rest/v1/{}?{}=eq.{}", base, table_name, id_col, id);

            println!(
                "📡 Supabase DELETE [lookup {} → {}] {}={}",
                table_type, table_name, id_col, id
            );

            let request = self.http.delete(&url);
            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| {
                    format!(
                        "Errore connessione Supabase DELETE {}: {}",
                        table_type, e
                    )
                })?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile eliminare {} id={}", table_type, id)
        }))
    }

    async fn post_lookup_row(
        &self,
        url: &str,
        body: &serde_json::Map<String, Value>,
        label: &str,
    ) -> Result<(), String> {
        let request = self
            .http
            .post(url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST {}: {}", label, e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase POST {} HTTP {}: {}",
            label, status, err_body
        ))
    }

    pub async fn fetch_servizi(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        match self
            .fetch_table("servizi", filter, None, Some("idservizio.asc"))
            .await
        {
            Ok(rows) => Ok(rows),
            Err(e) => {
                let el = e.to_lowercase();
                if el.contains("idservizio")
                    || el.contains("42703")
                    || el.contains("does not exist")
                {
                    println!("⚠️ order idservizio fallito, riprovo IdServizio: {}", e);
                    self.fetch_table("servizi", filter, None, Some("IdServizio.asc"))
                        .await
                } else {
                    Err(e)
                }
            }
        }
    }

    /// Una sola richiesta, con tetto di righe. `colonne` è l'elenco select (es. "idservizio,Prelievo_Data").
    pub async fn fetch_servizi_limit(
        &self,
        filter: &str,
        order: &str,
        limit: usize,
        colonne: &str,
    ) -> Result<Vec<Value>, String> {
        if crate::demo::is_active() {
            let cols = if colonne.trim().is_empty() { None } else { Some(colonne) };
            return crate::demo::select_limit(
                "servizi",
                Some(filter),
                Some(order),
                limit.clamp(1, 300),
                cols,
            );
        }
        let table_name = self
            .config
            .tables
            .table_name("servizi")
            .ok_or_else(|| "Tipo tabella Supabase sconosciuto: servizi".to_string())?;
        let base = self.config.url.trim_end_matches('/');
        let limit = limit.clamp(1, 300);
        let select_cols = if colonne.trim().is_empty() { "*" } else { colonne };
        let url = format!(
            "{}/rest/v1/{}?select={}&{}&order={}&limit={}",
            base, table_name, select_cols, filter, order, limit
        );
        println!("📡 Supabase GET servizi anteprima (limit {}): {}", limit, url);

        let request = self
            .http
            .get(&url)
            .header("Content-Type", "application/json");
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase: {}", e))?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Errore Supabase HTTP {}: {}", status, body));
        }
        response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta Supabase: {}", e))
    }

    /// Una pagina di servizi più il totale (Content-Range), senza scaricare le altre.
    pub async fn fetch_servizi_pagina(
        &self,
        filtri: &[(String, String)],
        colonne: &str,
        order: &str,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<Value>, u64), String> {
        if crate::demo::is_active() {
            let cols = if colonne.trim().is_empty() { None } else { Some(colonne) };
            return crate::demo::select_page(
                "servizi",
                filtri,
                order,
                offset,
                limit.clamp(1, 300),
                cols,
            );
        }
        let table_name = self
            .config
            .tables
            .table_name("servizi")
            .ok_or_else(|| "Tipo tabella Supabase sconosciuto: servizi".to_string())?;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        let limit = limit.clamp(1, 300);
        let fine = offset.saturating_add(limit.saturating_sub(1));
        let range = format!("{}-{}", offset, fine);
        let select_cols = if colonne.trim().is_empty() { "*" } else { colonne };

        let mut query: Vec<(&str, &str)> = Vec::with_capacity(filtri.len() + 2);
        query.push(("select", select_cols));
        query.push(("order", order));
        for (chiave, valore) in filtri {
            query.push((chiave.as_str(), valore.as_str()));
        }

        println!(
            "📡 Supabase GET servizi pagina offset {} limit {} filtri {}",
            offset,
            limit,
            filtri.len()
        );

        let request = self
            .http
            .get(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "count=exact")
            .header("Range", &range)
            .header("Range-Unit", "items")
            .query(&query);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase: {}", e))?;

        let status = response.status();
        let content_range = response
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();

        if status.as_u16() == 416 {
            let totale = totale_da_content_range(&content_range, 0, offset);
            return Ok((Vec::new(), totale));
        }
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Errore Supabase HTTP {}: {}", status, body));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta Supabase: {}", e))?;
        let totale = totale_da_content_range(&content_range, rows.len(), offset);
        println!("  → pagina {} righe, totale {}", rows.len(), totale);
        Ok((rows, totale))
    }

    /// Servizi con una colonna che contiene il testo (ilike, una sola pagina).
    /// Usa query() di reqwest così spazi e caratteri speciali vengono codificati
    /// nel modo che PostgREST si aspetta (senza virgolette %22 che non matchano).
    pub async fn fetch_servizi_ilike_colonna(
        &self,
        colonna: &str,
        valore: &str,
        order: &str,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        if crate::demo::is_active() {
            let pulito = valore.trim().replace('*', "").replace('%', "");
            if pulito.is_empty() {
                return Ok(Vec::new());
            }
            let filter = format!("{}=ilike.*{}*", colonna, pulito);
            return crate::demo::select_limit(
                "servizi",
                Some(&filter),
                Some(order),
                limit.clamp(1, 200),
                None,
            );
        }
        let table_name = self
            .config
            .tables
            .table_name("servizi")
            .ok_or_else(|| "Tipo tabella Supabase sconosciuto: servizi".to_string())?;

        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        let limit = limit.clamp(1, 200);
        let limit_s = limit.to_string();
        let pulito = valore.trim().replace('*', "").replace('%', "");
        if pulito.is_empty() {
            return Ok(Vec::new());
        }
        let pattern = format!("ilike.*{}*", pulito);

        println!(
            "📡 Supabase GET servizi ilike {} {}",
            colonna, pattern
        );

        let request = self
            .http
            .get(&url)
            .header("Content-Type", "application/json")
            .query(&[
                ("select", "*"),
                (colonna, pattern.as_str()),
                ("order", order),
                ("limit", limit_s.as_str()),
            ]);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Errore Supabase HTTP {}: {}", status, body));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta Supabase: {}", e))?;
        println!("  → {} righe", rows.len());
        Ok(rows)
    }

    pub async fn fetch_servizi_motivazioni(&self) -> Result<Vec<Value>, String> {
        self.fetch_table(
            "servizi",
            Some("Motivazione=not.is.null"),
            Some("Motivazione"),
            Some("Motivazione.asc"),
        )
        .await
    }

    /// Comuni/luoghi prelievo e destinazione dai servizi (autocomplete Nuovo Servizio).
    pub async fn fetch_servizi_localita_autocomplete(&self) -> Result<Vec<Value>, String> {
        let select_variants = [
            "Prelievo_Comune,Prelievo_Indirizzo,Destinazione_Comune,Destinazione_Indirizzo",
            "PRELIEVO_COMUNE,PRELIEVO_INDIRIZZO,DESTINAZIONE_COMUNE,DESTINAZIONE_INDIRIZZO",
        ];
        for select in select_variants {
            match self.fetch_table("servizi", None, Some(select), None).await {
                Ok(rows) if !rows.is_empty() => return Ok(rows),
                Ok(_) => continue,
                Err(e) => {
                    println!("⚠️ fetch_servizi_localita_autocomplete select {}: {}", select, e);
                    continue;
                }
            }
        }
        // Fallback: almeno i comuni di prelievo
        self.fetch_servizi_comuni_prelievo().await
    }

    /// Comuni di prelievo presenti nei servizi (solo colonna comune, leggero).
    pub async fn fetch_servizi_comuni_prelievo(&self) -> Result<Vec<Value>, String> {
        for col in ["Prelievo_Comune", "PRELIEVO_COMUNE", "Prelievo_comune"] {
            match self
                .fetch_table(
                    "servizi",
                    Some(&format!("{}=not.is.null", col)),
                    Some(col),
                    Some(&format!("{}.asc", col)),
                )
                .await
            {
                Ok(rows) if !rows.is_empty() => return Ok(rows),
                Ok(_) => continue,
                Err(e) => {
                    println!("⚠️ fetch_servizi_comuni_prelievo colonna {}: {}", col, e);
                    continue;
                }
            }
        }
        Err("Colonna Prelievo_Comune non trovata nella tabella servizi".to_string())
    }

    /// Elenco IdSocio presenti in almeno un servizio (solo colonna IdSocio, leggero).
    pub async fn fetch_servizi_idsocio(&self) -> Result<Vec<Value>, String> {
        for col in ["IdSocio", "IDSOCIO"] {
            match self
                .fetch_table(
                    "servizi",
                    Some(&format!("{}=not.is.null", col)),
                    Some(col),
                    None,
                )
                .await
            {
                Ok(rows) if !rows.is_empty() => return Ok(rows),
                Ok(_) => continue,
                Err(e) => {
                    println!("⚠️ fetch_servizi_idsocio colonna {}: {}", col, e);
                    continue;
                }
            }
        }
        Err("Colonna IdSocio non trovata nella tabella servizi".to_string())
    }

    /// Righe della vista FogliDiViaggio. `mezzo_id` filtra la colonna Mezzo (IdAutomezzo).
    pub async fn fetch_fogli_di_viaggio(&self, mezzo_id: Option<&str>) -> Result<Vec<Value>, String> {
        let filter = mezzo_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|id| format!("Mezzo=eq.{}", id));
        let filter_ref = filter.as_deref();
        let columns = Some(
            "id,Data,Mezzo,Km_Partenza,Km_Arrivo,Operatore,Trasportato,Partenza,Destinazione,Motivazione,Note_Finali,Km",
        );
        match self
            .fetch_table(
                "fogli_di_viaggio",
                filter_ref,
                columns,
                Some("Data.desc,id.desc"),
            )
            .await
        {
            Ok(rows) => Ok(rows),
            Err(e) => {
                let el = e.to_lowercase();
                if el.contains("data") || el.contains("order") || el.contains("42703") {
                    println!("⚠️ Ordinamento Data sui fogli di viaggio fallito, riprovo senza: {}", e);
                    self.fetch_table("fogli_di_viaggio", filter_ref, columns, None)
                        .await
                } else {
                    Err(e)
                }
            }
        }
    }

    /// Righe della tabella Rifornimenti. `mezzo_id` filtra la colonna Mezzo (IdAutomezzo).
    pub async fn fetch_rifornimenti(&self, mezzo_id: Option<&str>) -> Result<Vec<Value>, String> {
        let filter = mezzo_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|id| format!("Mezzo=eq.{}", id));
        let filter_ref = filter.as_deref();
        let columns = Some(
            "id,Data_Rifornimento,Mezzo,Operatore,Distributore,KM_Rifornimento,Litri,Costo_Rifornimento,Note_Rifornimento",
        );
        match self
            .fetch_table(
                "rifornimenti",
                filter_ref,
                columns,
                Some("Data_Rifornimento.desc,id.desc"),
            )
            .await
        {
            Ok(rows) => Ok(rows),
            Err(e) => {
                let el = e.to_lowercase();
                if el.contains("data_rifornimento") || el.contains("order") || el.contains("42703") {
                    println!("⚠️ Ordinamento rifornimenti fallito, riprovo senza: {}", e);
                    self.fetch_table("rifornimenti", filter_ref, columns, None)
                        .await
                } else {
                    Err(e)
                }
            }
        }
    }

    /// Inserisce un rifornimento.
    pub async fn insert_rifornimento(&self, body: &serde_json::Map<String, Value>) -> Result<(), String> {
        if body.is_empty() {
            return Err("Nessun dato da salvare".to_string());
        }
        if crate::demo::is_active() {
            crate::demo::insert("rifornimenti", body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.rifornimenti;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        println!("📡 Supabase POST [rifornimenti → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST rifornimenti: {}", e))?;
        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase POST rifornimenti HTTP {}: {}",
            status, err_body
        ))
    }

    /// Elimina un rifornimento per id.
    pub async fn delete_rifornimento(&self, id: i64) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", id);
            crate::demo::delete("rifornimenti", &filtro)?;
            return Ok(());
        }
        let table_name = &self.config.tables.rifornimenti;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}?id=eq.{}", base, table_name, id);
        println!("📡 Supabase DELETE [rifornimenti → {}] id={}", table_name, id);

        let request = self.http.delete(&url).header("Prefer", "return=minimal");
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase DELETE rifornimenti: {}", e))?;
        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase DELETE rifornimenti HTTP {}: {}",
            status, err_body
        ))
    }

    /// Solo Mezzo + km di arrivo/rientro (leggero, per ultimo chilometraggio mezzi).
    pub async fn fetch_servizi_mezzo_km(&self) -> Result<Vec<Value>, String> {
        // Nome reale in Servizi_supa: Km_Rientro (R maiuscola)
        let select_pairs = [
            "idservizio,Mezzo,Km_Rientro,Prelievo_Data",
            "idservizio,Mezzo,Km_rientro,Prelievo_Data",
            "idservizio,Mezzo,Km_Arrivo,Prelievo_Data",
            "Mezzo,Km_Rientro",
            "Mezzo,Km_rientro",
            "Mezzo,Km_Arrivo",
        ];
        let mut ultimo_errore = String::new();
        for select in select_pairs {
            match self.fetch_table("servizi", None, Some(select), None).await {
                Ok(rows) => return Ok(rows),
                Err(e) => {
                    println!("⚠️ fetch_servizi_mezzo_km select {}: {}", select, e);
                    ultimo_errore = e;
                }
            }
        }
        Err(if ultimo_errore.is_empty() {
            "Colonne Mezzo / Km_Rientro non trovate in Servizi_supa".to_string()
        } else {
            ultimo_errore
        })
    }

    /// Massimo idservizio in tabella (0 se vuota o colonna non trovata)
    pub async fn fetch_max_servizio_id(&self) -> Result<u32, String> {
        if crate::demo::is_active() {
            let rows = crate::demo::select("servizi", None, Some("idservizio"), None)?;
            let mut max_id: u32 = 0;
            for row in rows {
                if let Some(v) = row.get("idservizio").or_else(|| row.get("IdServizio")) {
                    let n = v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0) as u32;
                    if n > max_id { max_id = n; }
                }
            }
            return Ok(max_id);
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');

        for id_col in ["idservizio", "IdServizio", "IDSERVIZIO"] {
            let url = format!(
                "{}/rest/v1/{}?select={}&order={}.desc&limit=1",
                base, table_name, id_col, id_col
            );

            println!("📡 Supabase GET max idservizio [{}]: {}", id_col, url);

            let request = self
                .http
                .get(&url)
                .header("Content-Type", "application/json");

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase max idservizio: {}", e))?;

            if !response.status().is_success() {
                continue;
            }

            let rows: Vec<Value> = response
                .json()
                .await
                .map_err(|e| format!("Errore parsing max idservizio: {}", e))?;

            if let Some(row) = rows.first() {
                let id_str = get_field(row, id_col);
                if let Ok(id) = id_str.parse::<u32>() {
                    return Ok(id);
                }
            }

            return Ok(0);
        }

        Err("Impossibile determinare il massimo idservizio in Servizi_supa".to_string())
    }

    /// Aggiorna un servizio per IdServizio (PATCH PostgREST)
    pub async fn patch_servizio(
        &self,
        id_servizio: u32,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("idservizio=eq.{}", id_servizio);
            crate::demo::patch("servizi", &filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?idservizio=eq.{}",
            base, table_name, id_servizio
        );

        println!("📡 Supabase PATCH [servizi → {}] idservizio={}", table_name, id_servizio);

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase PATCH: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();

        // Fallback: prova altri nomi colonna ID
        for id_col in ["IdServizio", "IDSERVIZIO"] {
            let url_alt = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id_servizio
            );
            let request2 = self
                .http
                .patch(&url_alt)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=minimal")
                .json(body);
            let response2 = self
                .apply_auth_headers(request2)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH: {}", e))?;
            if response2.status().is_success() {
                return Ok(());
            }
        }

        Err(format!("Errore Supabase PATCH HTTP {}: {}", status, err_body))
    }

    /// Controlla se una colonna esiste su Servizi.
    /// Ok(true) = esiste, Ok(false) = non esiste, Err = problema di rete o altro.
    pub async fn colonna_servizi_esiste(&self, colonna: &str) -> Result<bool, String> {
        if crate::demo::is_active() {
            return Ok(true);
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?select={}&limit=1",
            base, table_name, colonna
        );
        let request = self.http.get(&url).header("Accept", "application/json");
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase: {}", e))?;
        if response.status().is_success() {
            return Ok(true);
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        let basso = err_body.to_lowercase();
        if status.as_u16() == 400
            && (basso.contains("does not exist")
                || basso.contains("could not find")
                || basso.contains("42703"))
        {
            return Ok(false);
        }
        Err(format!(
            "Errore Supabase HTTP {}: {}",
            status, err_body
        ))
    }

    /// Aggiorna tutti i servizi che rispettano un filtro PostgREST (es. Oper=eq.NOME)
    pub async fn patch_servizi_filtro(
        &self,
        filtro: &str,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            crate::demo::patch("servizi", filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}?{}", base, table_name, filtro);

        println!("📡 Supabase PATCH [servizi → {}] filtro={}", table_name, filtro);

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase PATCH filtro: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase PATCH filtro HTTP {}: {}",
            status, err_body
        ))
    }

    /// Inserisce un nuovo servizio (POST PostgREST)
    pub async fn insert_servizio(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<Value, String> {
        if body.is_empty() {
            return Err("Nessun campo da inserire per il nuovo servizio".to_string());
        }

        if crate::demo::is_active() {
            return crate::demo::insert("servizi", body);
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        println!("📡 Supabase POST [servizi → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST servizi: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase POST servizi HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta insert servizio: {}", e))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo insert servizio".to_string())
    }

    /// Elimina un servizio per idservizio (DELETE PostgREST)
    pub async fn delete_servizio(&self, id_servizio: u32) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("idservizio=eq.{}", id_servizio);
            crate::demo::delete("servizi", &filtro)?;
            return Ok(());
        }
        let table_name = &self.config.tables.servizi;
        let base = self.config.url.trim_end_matches('/');

        let mut last_error = None;
        for id_col in ["idservizio", "IdServizio", "IDSERVIZIO"] {
            let url = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id_servizio
            );

            println!(
                "📡 Supabase DELETE [servizi → {}] {}={}",
                table_name, id_col, id_servizio
            );

            let request = self.http.delete(&url);
            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase DELETE servizi: {}", e))?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile eliminare servizio idservizio={}", id_servizio)
        }))
    }

    /// Storico tesseramenti: tabella dedicata (più anni per IdSocio).
    pub async fn fetch_tesseramenti(
        &self,
        filter: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table(
            "tesseramenti",
            filter,
            None,
            Some("Anno.desc.nullslast,DataTesseramento.desc.nullslast"),
        )
            .await
    }

    /// Appunti di un autore per una data.
    pub async fn fetch_appunti_by_owner_day(
        &self,
        user_id: &str,
        data: &str,
    ) -> Result<Vec<Value>, String> {
        let uid = user_id.trim();
        let day = data.trim();
        if uid.is_empty() || day.is_empty() {
            return Err("user_id e data obbligatori per gli appunti".to_string());
        }
        let filter = format!(
            "user_id=eq.{}&data=eq.{}",
            encode_query_value(uid),
            encode_query_value(day)
        );
        self.fetch_table(
            "appunti",
            Some(&filter),
            None,
            Some("ordine.asc.nullslast,created_at.asc.nullslast"),
        )
        .await
    }

    /// Appunti pubblici (visibilita=tutti) per una data.
    pub async fn fetch_appunti_tutti_day(&self, data: &str) -> Result<Vec<Value>, String> {
        let day = data.trim();
        if day.is_empty() {
            return Err("data obbligatoria".to_string());
        }
        let filter = format!(
            "visibilita=eq.tutti&data=eq.{}",
            encode_query_value(day)
        );
        self.fetch_table(
            "appunti",
            Some(&filter),
            None,
            Some("ordine.asc.nullslast,created_at.asc.nullslast"),
        )
        .await
    }

    /// Solo colonna `data` degli appunti di un autore in un intervallo (per evidenziare il calendario).
    pub async fn fetch_appunti_date_owner_range(
        &self,
        user_id: &str,
        da: &str,
        a: &str,
    ) -> Result<Vec<Value>, String> {
        let uid = user_id.trim();
        let from = da.trim();
        let to = a.trim();
        if uid.is_empty() || from.is_empty() || to.is_empty() {
            return Err("user_id, da e a obbligatori".to_string());
        }
        let filter = format!(
            "user_id=eq.{}&data=gte.{}&data=lte.{}",
            encode_query_value(uid),
            encode_query_value(from),
            encode_query_value(to)
        );
        self.fetch_table("appunti", Some(&filter), Some("data"), None)
            .await
    }

    /// Solo colonna `data` degli appunti visibili a tutti in un intervallo.
    pub async fn fetch_appunti_date_tutti_range(
        &self,
        da: &str,
        a: &str,
    ) -> Result<Vec<Value>, String> {
        let from = da.trim();
        let to = a.trim();
        if from.is_empty() || to.is_empty() {
            return Err("da e a obbligatori".to_string());
        }
        let filter = format!(
            "visibilita=eq.tutti&data=gte.{}&data=lte.{}",
            encode_query_value(from),
            encode_query_value(to)
        );
        self.fetch_table("appunti", Some(&filter), Some("data"), None)
            .await
    }

    /// Appunti il cui testo è uguale (esatto) oppure contiene la frase cercata.
    pub async fn fetch_appunti_testo(
        &self,
        filtro_extra: &str,
        testo: &str,
        esatto: bool,
    ) -> Result<Vec<Value>, String> {
        let extra = filtro_extra.trim();
        let q = testo.trim();
        if extra.is_empty() || q.is_empty() {
            return Err("Filtro e testo obbligatori".to_string());
        }
        let filter = format!(
            "{}&testo=ilike.{}",
            extra,
            if esatto {
                encode_query_value(q)
            } else {
                format!("*{}*", encode_query_value(q))
            }
        );
        self.fetch_table(
            "appunti",
            Some(&filter),
            None,
            Some("data.desc.nullslast,created_at.desc.nullslast"),
        )
        .await
    }

    /// Appunti per elenco id (uuid).
    pub async fn fetch_appunti_by_ids(&self, ids: &[String]) -> Result<Vec<Value>, String> {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut parts = Vec::new();
        for id in ids {
            let t = id.trim();
            if !t.is_empty() {
                parts.push(t.to_string());
            }
        }
        if parts.is_empty() {
            return Ok(vec![]);
        }
        let filter = format!("id=in.({})", parts.join(","));
        self.fetch_table("appunti", Some(&filter), None, None)
            .await
    }

    /// Righe destinatari dove l'utente è destinatario.
    pub async fn fetch_appunti_destinatari_for_user(
        &self,
        user_id: &str,
    ) -> Result<Vec<Value>, String> {
        let uid = user_id.trim();
        if uid.is_empty() {
            return Err("user_id obbligatorio".to_string());
        }
        let filter = format!("user_id=eq.{}", encode_query_value(uid));
        self.fetch_table("appunti_destinatari", Some(&filter), None, None)
            .await
    }

    /// Destinatari di un appunto.
    pub async fn fetch_appunti_destinatari_for_appunto(
        &self,
        appunto_id: &str,
    ) -> Result<Vec<Value>, String> {
        let aid = appunto_id.trim();
        if aid.is_empty() {
            return Ok(vec![]);
        }
        let filter = format!("appunto_id=eq.{}", encode_query_value(aid));
        self.fetch_table("appunti_destinatari", Some(&filter), None, None)
            .await
    }

    /// Sostituisce i destinatari di un appunto.
    pub async fn replace_appunti_destinatari(
        &self,
        appunto_id: &str,
        destinatari: &[String],
    ) -> Result<(), String> {
        let aid = appunto_id.trim();
        if aid.is_empty() {
            return Err("appunto_id obbligatorio".to_string());
        }
        let table_name = &self.config.tables.appunti_destinatari;
        let base = self.config.url.trim_end_matches('/');

        let del_url = format!(
            "{}/rest/v1/{}?appunto_id=eq.{}",
            base,
            table_name,
            encode_query_value(aid)
        );
        println!(
            "📡 Supabase DELETE [appunti_destinatari → {}] appunto_id={}",
            table_name, aid
        );
        let del_req = self.http.delete(&del_url);
        let del_resp = self
            .apply_auth_headers(del_req)
            .send()
            .await
            .map_err(|e| format!("Errore DELETE destinatari appunti: {}", e))?;
        if !del_resp.status().is_success() {
            let status = del_resp.status();
            let body = del_resp.text().await.unwrap_or_default();
            return Err(format!(
                "Errore cancellazione destinatari HTTP {}: {}",
                status, body
            ));
        }

        let mut rows = Vec::new();
        for d in destinatari {
            let uid = d.trim();
            if uid.is_empty() {
                continue;
            }
            rows.push(serde_json::json!({
                "appunto_id": aid,
                "user_id": uid
            }));
        }
        if rows.is_empty() {
            return Ok(());
        }

        let post_url = format!("{}/rest/v1/{}", base, table_name);
        println!(
            "📡 Supabase POST [appunti_destinatari → {}] {} riga/e",
            table_name,
            rows.len()
        );
        let post_req = self
            .http
            .post(&post_url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(&rows);
        let post_resp = self
            .apply_auth_headers(post_req)
            .send()
            .await
            .map_err(|e| format!("Errore POST destinatari appunti: {}", e))?;
        if !post_resp.status().is_success() {
            let status = post_resp.status();
            let body = post_resp.text().await.unwrap_or_default();
            return Err(format!(
                "Errore inserimento destinatari HTTP {}: {}",
                status, body
            ));
        }
        Ok(())
    }

    /// Inserisce o aggiorna un appunto (PATCH se id presente).
    pub async fn upsert_appunto(
        &self,
        body: &serde_json::Map<String, Value>,
        row_id: Option<&str>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", id);
                return crate::demo::upsert("appunti", &filtro, body);
            }
            return crate::demo::insert("appunti", body);
        }
        let table_name = &self.config.tables.appunti;
        let base = self.config.url.trim_end_matches('/');

        let response = if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
            let url = format!(
                "{}/rest/v1/{}?id=eq.{}",
                base,
                table_name,
                encode_query_value(id)
            );
            println!("📡 Supabase PATCH [appunti → {}] id={}", table_name, id);
            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);
            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH appunti: {}", e))?
        } else {
            let url = format!("{}/rest/v1/{}", base, table_name);
            println!("📡 Supabase POST [appunti → {}]", table_name);
            let request = self
                .http
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);
            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase POST appunti: {}", e))?
        };

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase salvataggio appunti HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta appunti: {}", e))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo salvataggio appunto".to_string())
    }

    /// Elimina un appunto solo se appartiene a user_id (destinatari in CASCADE).
    pub async fn delete_appunto(&self, row_id: &str, user_id: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", row_id);
            crate::demo::delete("appunti", &filtro)?;
            return Ok(());
        }
        let id = row_id.trim();
        let uid = user_id.trim();
        if id.is_empty() || uid.is_empty() {
            return Err("id e user_id obbligatori per eliminare un appunto".to_string());
        }
        let table_name = &self.config.tables.appunti;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?id=eq.{}&user_id=eq.{}",
            base,
            table_name,
            encode_query_value(id),
            encode_query_value(uid)
        );
        println!(
            "📡 Supabase DELETE [appunti → {}] id={} user_id={}",
            table_name, id, uid
        );
        let request = self.http.delete(&url);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase DELETE appunti: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase eliminazione appunto HTTP {}: {}",
                status, err_body
            ));
        }
        Ok(())
    }

    /// Risposte di un appunto (ordine cronologico).
    pub async fn fetch_appunti_risposte(
        &self,
        appunto_id: &str,
    ) -> Result<Vec<Value>, String> {
        let aid = appunto_id.trim();
        if aid.is_empty() {
            return Ok(vec![]);
        }
        let filter = format!("appunto_id=eq.{}", encode_query_value(aid));
        self.fetch_table(
            "appunti_risposte",
            Some(&filter),
            None,
            Some("created_at.asc.nullslast"),
        )
        .await
    }

    /// Risposte per più appunti (per conteggio).
    pub async fn fetch_appunti_risposte_by_appunti(
        &self,
        appunto_ids: &[String],
    ) -> Result<Vec<Value>, String> {
        if appunto_ids.is_empty() {
            return Ok(vec![]);
        }
        let parts: Vec<String> = appunto_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            return Ok(vec![]);
        }
        let filter = format!("appunto_id=in.({})", parts.join(","));
        self.fetch_table("appunti_risposte", Some(&filter), None, None)
            .await
    }

    pub async fn insert_appunto_risposta(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            return crate::demo::insert("appunti_risposte", body);
        }
        let table_name = &self.config.tables.appunti_risposte;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        println!("📡 Supabase POST [appunti_risposte → {}]", table_name);
        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione POST risposta appunto: {}", e))?;
        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore salvataggio risposta HTTP {}: {}",
                status, err_body
            ));
        }
        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta: {}", e))?;
        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo salvataggio risposta".to_string())
    }

    /// Elimina risposta: autore della risposta oppure autore dell'appunto (passare user_id chiamante).
    pub async fn delete_appunto_risposta(
        &self,
        risposta_id: &str,
        user_id: &str,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", risposta_id);
            crate::demo::delete("appunti_risposte", &filtro)?;
            return Ok(());
        }
        let rid = risposta_id.trim();
        let uid = user_id.trim();
        if rid.is_empty() || uid.is_empty() {
            return Err("id risposta e user_id obbligatori".to_string());
        }
        let table_name = &self.config.tables.appunti_risposte;
        let base = self.config.url.trim_end_matches('/');

        // Prima prova: solo se è l'autore della risposta
        let url_own = format!(
            "{}/rest/v1/{}?id=eq.{}&user_id=eq.{}",
            base,
            table_name,
            encode_query_value(rid),
            encode_query_value(uid)
        );
        let resp = self
            .apply_auth_headers(self.http.delete(&url_own))
            .send()
            .await
            .map_err(|e| format!("Errore DELETE risposta: {}", e))?;
        if resp.status().is_success() {
            return Ok(());
        }

        // Seconda: autore dell'appunto può cancellare qualsiasi risposta
        let filter = format!("id=eq.{}", encode_query_value(rid));
        let rows = self
            .fetch_table("appunti_risposte", Some(&filter), None, None)
            .await?;
        let row = rows
            .first()
            .ok_or_else(|| "Risposta non trovata".to_string())?;
        let appunto_id = get_field(row, "appunto_id");
        if appunto_id.is_empty() {
            return Err("Risposta senza appunto collegato".to_string());
        }
        let app_filter = format!(
            "id=eq.{}&user_id=eq.{}",
            encode_query_value(&appunto_id),
            encode_query_value(uid)
        );
        let apps = self
            .fetch_table("appunti", Some(&app_filter), None, None)
            .await?;
        if apps.is_empty() {
            return Err("Puoi eliminare solo le tue risposte (o quelle sotto i tuoi appunti)".to_string());
        }
        let url = format!(
            "{}/rest/v1/{}?id=eq.{}",
            base,
            table_name,
            encode_query_value(rid)
        );
        let resp2 = self
            .apply_auth_headers(self.http.delete(&url))
            .send()
            .await
            .map_err(|e| format!("Errore DELETE risposta: {}", e))?;
        if !resp2.status().is_success() {
            let status = resp2.status();
            let body = resp2.text().await.unwrap_or_default();
            return Err(format!(
                "Errore eliminazione risposta HTTP {}: {}",
                status, body
            ));
        }
        Ok(())
    }

    /// Telefoni del socio (più numeri per IdSocio).
    pub async fn fetch_telefoni(
        &self,
        filter: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table(
            "telefoni",
            filter,
            None,
            Some("OrdineUtilizzo.asc.nullslast,Telefono.asc.nullslast"),
        )
        .await
    }

    /// Email del socio (più indirizzi per IdSocio).
    pub async fn fetch_email_socio(
        &self,
        filter: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.fetch_table(
            "email",
            filter,
            None,
            Some("OrdineUtilizzo.asc.nullslast,Email.asc.nullslast"),
        )
        .await
    }

    /// Inserisce o aggiorna una riga telefono socio.
    pub async fn upsert_socio_telefono(
        &self,
        body: &serde_json::Map<String, Value>,
        row_id: Option<&str>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            if let Some(rid) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", rid);
                return crate::demo::upsert("telefoni", &filtro, body);
            }
            return crate::demo::insert("telefoni", body);
        }
        self.upsert_named_table("telefoni", body, row_id).await
    }

    /// Inserisce o aggiorna una riga email socio.
    pub async fn upsert_socio_email(
        &self,
        body: &serde_json::Map<String, Value>,
        row_id: Option<&str>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            if let Some(rid) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", rid);
                return crate::demo::upsert("email", &filtro, body);
            }
            return crate::demo::insert("email", body);
        }
        self.upsert_named_table("email", body, row_id).await
    }

    async fn upsert_named_table(
        &self,
        table_type: &str,
        body: &serde_json::Map<String, Value>,
        row_id: Option<&str>,
    ) -> Result<Value, String> {
        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');

        let response = if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
            let url = format!("{}/rest/v1/{}?id=eq.{}", base, table_name, id);
            println!(
                "📡 Supabase PATCH [{} → {}] id={}",
                table_type, table_name, id
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);

            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH {}: {}", table_type, e))?
        } else {
            let url = format!("{}/rest/v1/{}", base, table_name);
            println!("📡 Supabase POST [{} → {}]", table_type, table_name);

            let request = self
                .http
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);

            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase POST {}: {}", table_type, e))?
        };

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase salvataggio {} HTTP {}: {}",
                table_type, status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta salvataggio {}: {}", table_type, e))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| format!("Nessuna riga restituita dopo salvataggio {}", table_type))
    }

    /// Elimina telefono per id (o IdSocio+Telefono come fallback).
    pub async fn delete_socio_telefono(
        &self,
        row_id: Option<&str>,
        idsocio: &str,
        telefono: &str,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            if let Some(rid) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", rid);
                crate::demo::delete("telefoni", &filtro)?;
            } else {
                let filtro = format!("IdSocio=eq.{}&Telefono=eq.{}", idsocio, telefono);
                crate::demo::delete("telefoni", &filtro)?;
            }
            return Ok(());
        }
        self.delete_named_contato("telefoni", row_id, idsocio, "Telefono", telefono)
            .await
    }

    /// Elimina email per id (o IdSocio+Email come fallback).
    pub async fn delete_socio_email(
        &self,
        row_id: Option<&str>,
        idsocio: &str,
        email: &str,
    ) -> Result<(), String> {
        if crate::demo::is_active() {
            if let Some(rid) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", rid);
                crate::demo::delete("email", &filtro)?;
            } else {
                let filtro = format!("IdSocio=eq.{}&Email=eq.{}", idsocio, email);
                crate::demo::delete("email", &filtro)?;
            }
            return Ok(());
        }
        self.delete_named_contato("email", row_id, idsocio, "Email", email)
            .await
    }

    async fn delete_named_contato(
        &self,
        table_type: &str,
        row_id: Option<&str>,
        idsocio: &str,
        value_col: &str,
        value: &str,
    ) -> Result<(), String> {
        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');

        let url = if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
            format!("{}/rest/v1/{}?id=eq.{}", base, table_name, id)
        } else {
            let idsocio = idsocio.trim();
            let value = value.trim();
            if idsocio.is_empty() || value.is_empty() {
                return Err(format!(
                    "Per eliminare {} servono id riga oppure IdSocio + {}",
                    table_type, value_col
                ));
            }
                format!(
                "{}/rest/v1/{}?IdSocio=eq.{}&{}=eq.{}",
                base,
                table_name,
                encode_query_value(idsocio),
                value_col,
                encode_query_value(value)
            )
        };

        println!("📡 Supabase DELETE [{} → {}] {}", table_type, table_name, url);

        let request = self.http.delete(&url);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase DELETE {}: {}", table_type, e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase DELETE {} HTTP {}: {}",
            table_type, status, err_body
        ))
    }

    /// Toglie la spunta Principale da tutti i telefoni del socio (opz. eccetto un id).
    pub async fn clear_principale_telefoni(
        &self,
        idsocio: &str,
        except_id: Option<&str>,
    ) -> Result<(), String> {
        self.clear_principale_contatti("telefoni", idsocio, except_id)
            .await
    }

    /// Toglie la spunta Principale da tutte le email del socio (opz. eccetto un id).
    pub async fn clear_principale_email(
        &self,
        idsocio: &str,
        except_id: Option<&str>,
    ) -> Result<(), String> {
        self.clear_principale_contatti("email", idsocio, except_id)
            .await
    }

    async fn clear_principale_contatti(
        &self,
        table_type: &str,
        idsocio: &str,
        except_id: Option<&str>,
    ) -> Result<(), String> {
        let idsocio = idsocio.trim();
        if idsocio.is_empty() {
            return Ok(());
        }

        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');

        let mut url = format!(
            "{}/rest/v1/{}?IdSocio=eq.{}&Principale=eq.true",
            base, table_name, idsocio
        );
        if let Some(id) = except_id.map(str::trim).filter(|s| !s.is_empty()) {
            url.push_str(&format!("&id=neq.{}", id));
        }

        let body = serde_json::json!({ "Principale": false });
        println!(
            "📡 Supabase PATCH clear Principale [{} → {}] IdSocio={}",
            table_type, table_name, idsocio
        );

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(&body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| {
                format!(
                    "Errore connessione Supabase clear Principale {}: {}",
                    table_type, e
                )
            })?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore clear Principale {} HTTP {}: {}",
            table_type, status, err_body
        ))
    }

    /// Aggiorna un tesserato per IdSocio (PATCH PostgREST)
    pub async fn patch_tesserato(
        &self,
        idsocio: &str,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("IdSocio=eq.{}", idsocio);
            crate::demo::patch("tesserati", &filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.tesserati;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?IdSocio=eq.{}",
            base, table_name, idsocio
        );

        println!(
            "📡 Supabase PATCH [tesserati → {}] IdSocio={}",
            table_name, idsocio
        );

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase PATCH tesserati: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }

        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!("HTTP {}: {}", status, err_body))
    }

    /// Inserisce un nuovo tesserato (POST PostgREST)
    pub async fn insert_tesserato(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            return crate::demo::insert("tesserati", body);
        }
        let table_name = &self.config.tables.tesserati;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        println!("📡 Supabase POST [tesserati → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST tesserati: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase POST tesserati HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta insert tesserato: {}", e))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo insert tesserato".to_string())
    }

    /// Aggiorna un automezzo per IdAutomezzo (PATCH PostgREST)
    pub async fn patch_automezzo(
        &self,
        id_automezzo: u32,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("IdAutomezzo=eq.{}", id_automezzo);
            crate::demo::patch("automezzi", &filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.automezzi;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["IdAutomezzo", "ID_AUTOMEZZO", "id"] {
            let url = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id_automezzo
            );

            println!(
                "📡 Supabase PATCH [automezzi → {}] {}={}",
                table_name, id_col, id_automezzo
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=minimal")
                .json(body);

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH automezzi: {}", e))?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile aggiornare automezzo IdAutomezzo={}", id_automezzo)
        }))
    }

    /// Aggiorna una tratta per IdTratta (PATCH PostgREST)
    pub async fn patch_tratta(
        &self,
        id_tratta: u32,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }

        if crate::demo::is_active() {
            let filtro = format!("IdTratta=eq.{}", id_tratta);
            crate::demo::patch("tratte", &filtro, body)?;
            return Ok(());
        }
        let table_name = &self.config.tables.tratte;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["IdTratta", "ID_TRATTA", "id"] {
            let url = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id_tratta
            );

            println!(
                "📡 Supabase PATCH [tratte → {}] {}={}",
                table_name, id_col, id_tratta
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=minimal")
                .json(body);

            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH tratte: {}", e))?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!("Impossibile aggiornare tratta IdTratta={}", id_tratta)
        }))
    }

    /// Elimina un automezzo per IdAutomezzo (DELETE PostgREST)
    pub async fn delete_automezzo(&self, id_automezzo: u32) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("IdAutomezzo=eq.{}", id_automezzo);
            crate::demo::delete("automezzi", &filtro)?;
            return Ok(());
        }
        let table_name = &self.config.tables.automezzi;
        let base = self.config.url.trim_end_matches('/');
        let mut last_error: Option<String> = None;

        for id_col in ["IdAutomezzo", "ID_AUTOMEZZO", "id_automezzo"] {
            let url = format!(
                "{}/rest/v1/{}?{}=eq.{}",
                base, table_name, id_col, id_automezzo
            );

            println!(
                "📡 Supabase DELETE [automezzi → {}] {}={}",
                table_name, id_col, id_automezzo
            );

            let request = self.http.delete(&url);
            let response = self
                .apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase DELETE automezzi: {}", e))?;

            if response.status().is_success() {
                return Ok(());
            }

            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            last_error = Some(format!("HTTP {}: {}", status, err_body));
        }

        Err(last_error.unwrap_or_else(|| {
            format!(
                "Impossibile eliminare automezzo IdAutomezzo={}",
                id_automezzo
            )
        }))
    }

    /// Inserisce un nuovo automezzo (POST PostgREST)
    pub async fn insert_automezzo(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            return crate::demo::insert("automezzi", body);
        }
        let table_name = &self.config.tables.automezzi;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);

        println!("📡 Supabase POST [automezzi → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);

        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST automezzi: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase POST automezzi HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta insert automezzo: {}", e))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo insert automezzo".to_string())
    }

    pub async fn fetch_manutenzioni(&self, filter: Option<&str>) -> Result<Vec<Value>, String> {
        self.fetch_table(
            "manutenzioni",
            filter,
            None,
            Some("IdManutenzione.desc"),
        )
        .await
    }

    pub async fn insert_manutenzione(
        &self,
        body: &serde_json::Map<String, Value>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            return crate::demo::insert("manutenzioni", body);
        }
        if body.is_empty() {
            return Err("Nessun campo da inserire per la manutenzione".to_string());
        }
        let table_name = &self.config.tables.manutenzioni;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}", base, table_name);
        println!("📡 Supabase POST [manutenzioni → {}]", table_name);

        let request = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=representation")
            .json(body);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase POST manutenzioni: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase POST manutenzioni HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta insert manutenzione: {}", e))?;
        rows.into_iter()
            .next()
            .ok_or_else(|| "Nessuna riga restituita dopo insert manutenzione".to_string())
    }

    pub async fn patch_manutenzione(
        &self,
        id_manutenzione: u64,
        body: &serde_json::Map<String, Value>,
    ) -> Result<(), String> {
        if body.is_empty() {
            return Ok(());
        }
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", id_manutenzione);
            crate::demo::patch("manutenzioni", &filtro, body)?;
            let _ = crate::demo::patch(
                "manutenzioni",
                &format!("IdManutenzione=eq.{}", id_manutenzione),
                body,
            );
            return Ok(());
        }
        let table_name = &self.config.tables.manutenzioni;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?IdManutenzione=eq.{}",
            base, table_name, id_manutenzione
        );
        println!(
            "📡 Supabase PATCH [manutenzioni → {}] IdManutenzione={}",
            table_name, id_manutenzione
        );

        let request = self
            .http
            .patch(&url)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal")
            .json(body);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase PATCH manutenzioni: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase PATCH manutenzioni HTTP {}: {}",
            status, err_body
        ))
    }

    /// Salva una riga in Tesseramenti_supa:
    /// - se c'è `row_id` → PATCH (modifica)
    /// - altrimenti → POST (nuovo)
    /// Non usa ON CONFLICT: sulla tabella non c'è UNIQUE(IdSocio, Anno).
    pub async fn upsert_tesseramento(
        &self,
        body: &serde_json::Map<String, Value>,
        row_id: Option<&str>,
    ) -> Result<Value, String> {
        if crate::demo::is_active() {
            if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
                let filtro = format!("id=eq.{}", id);
                return crate::demo::upsert("tesseramenti", &filtro, body);
            }
            return crate::demo::insert("tesseramenti", body);
        }
        let idsocio = body
            .get("IdSocio")
            .map(json_to_string)
            .unwrap_or_default();
        let anno = body.get("Anno").map(json_to_string).unwrap_or_default();

        if idsocio.is_empty() || anno.is_empty() {
            return Err("IdSocio e Anno obbligatori per il tesseramento".to_string());
        }

        let table_name = &self.config.tables.tesseramenti;
        let base = self.config.url.trim_end_matches('/');

        let response = if let Some(id) = row_id.map(str::trim).filter(|s| !s.is_empty()) {
            let url = format!("{}/rest/v1/{}?id=eq.{}", base, table_name, id);
            println!(
                "📡 Supabase PATCH [tesseramenti → {}] id={} IdSocio={} Anno={}",
                table_name, id, idsocio, anno
            );

            let request = self
                .http
                .patch(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);

            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase PATCH tesseramenti: {}", e))?
        } else {
            let url = format!("{}/rest/v1/{}", base, table_name);
            println!(
                "📡 Supabase POST [tesseramenti → {}] IdSocio={} Anno={}",
                table_name, idsocio, anno
            );

            let request = self
                .http
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Prefer", "return=representation")
                .json(body);

            self.apply_auth_headers(request)
                .send()
                .await
                .map_err(|e| format!("Errore connessione Supabase POST tesseramenti: {}", e))?
        };

        if !response.status().is_success() {
            let status = response.status();
            let err_body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Errore Supabase salvataggio tesseramenti HTTP {}: {}",
                status, err_body
            ));
        }

        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore parsing risposta salvataggio tesseramenti: {}", e))?;

        rows.into_iter().next().ok_or_else(|| {
            format!(
                "Nessuna riga restituita dopo salvataggio tesseramento IdSocio={} Anno={}",
                idsocio, anno
            )
        })
    }

    /// Elimina una riga dello storico tesseramenti (colonna id).
    pub async fn delete_tesseramento(&self, row_id: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("id=eq.{}", row_id);
            crate::demo::delete("tesseramenti", &filtro)?;
            return Ok(());
        }
        let id = row_id.trim().trim_matches('"');
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return Err("Id tesseramento non valido".to_string());
        }
        let table_name = &self.config.tables.tesseramenti;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}?id=eq.{}", base, table_name, id);
        println!("📡 Supabase DELETE [tesseramenti → {}] id={}", table_name, id);

        let request = self.http.delete(&url);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase DELETE tesseramenti: {}", e))?;

        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase DELETE tesseramenti HTTP {}: {}",
            status, err_body
        ))
    }

    /// True se questo IdSocio compare come socio trasportato in almeno un servizio.
    pub async fn socio_ha_servizi_collegati(&self, idsocio: &str) -> Result<bool, String> {
        let id = idsocio.trim();
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return Err("IdSocio non valido".to_string());
        }
        let table_name = self
            .config
            .tables
            .table_name("servizi")
            .ok_or_else(|| "Tabella servizi sconosciuta".to_string())?;
        let base = self.config.url.trim_end_matches('/');
        let url = format!(
            "{}/rest/v1/{}?select=idservizio&IdSocio=eq.{}&limit=1",
            base, table_name, id
        );
        let request = self.http.get(&url).header("Content-Type", "application/json");
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase servizi socio: {}", e))?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Errore Supabase servizi socio HTTP {}: {}", status, body));
        }
        let rows: Vec<Value> = response
            .json()
            .await
            .map_err(|e| format!("Errore lettura servizi del socio: {}", e))?;
        Ok(!rows.is_empty())
    }

    /// Cancella tutte le righe di una tabella con questo IdSocio.
    pub async fn delete_righe_idsocio(&self, table_type: &str, idsocio: &str) -> Result<(), String> {
        if crate::demo::is_active() {
            let filtro = format!("IdSocio=eq.{}", idsocio);
            crate::demo::delete(table_type, &filtro)?;
            return Ok(());
        }
        let id = idsocio.trim();
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return Err("IdSocio non valido".to_string());
        }
        let table_name = self
            .config
            .tables
            .table_name(table_type)
            .ok_or_else(|| format!("Tabella sconosciuta: {}", table_type))?;
        let base = self.config.url.trim_end_matches('/');
        let url = format!("{}/rest/v1/{}?IdSocio=eq.{}", base, table_name, id);
        println!("📡 Supabase DELETE [{} → {}] IdSocio={}", table_type, table_name, id);
        let request = self.http.delete(&url);
        let response = self
            .apply_auth_headers(request)
            .send()
            .await
            .map_err(|e| format!("Errore connessione Supabase DELETE {}: {}", table_type, e))?;
        if response.status().is_success() {
            return Ok(());
        }
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        Err(format!(
            "Errore Supabase DELETE {} HTTP {}: {}",
            table_type, status, err_body
        ))
    }

    /// Aggiorna i campi tessera “corrente” su tesserati (usati da Elenco Soci).
    pub async fn sync_tesseramento_su_tesserati(
        &self,
        idsocio: &str,
        anno: &str,
        numero: Option<&Value>,
        data: Option<&Value>,
        tipologia: Option<&Value>,
    ) -> Result<(), String> {
        if idsocio.is_empty() || anno.is_empty() {
            return Ok(());
        }

        let mut patch = serde_json::Map::new();
        patch.insert("Tesseramento_Anno".to_string(), serde_json::json!(anno));
        if let Some(numero) = numero {
            patch.insert("Tesseramento_Numero".to_string(), numero.clone());
        }
        if let Some(data) = data {
            patch.insert("Tesseramento_Data".to_string(), data.clone());
        }
        if let Some(tipologia) = tipologia {
            let tip = json_to_string(tipologia);
            if !tip.is_empty() {
                patch.insert("TipologiaSocio".to_string(), tipologia.clone());
            }
        }

        println!(
            "📡 Sync tesseramento corrente su tesserati IdSocio={} Anno={}",
            idsocio, anno
        );
        self.patch_tesserato(idsocio, &patch).await
    }
}

/// Codifica un valore per filtri query PostgREST.
fn encode_query_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Colonna testo nella tabella TipoSocio_supa (es. TipologiaSocio)
fn resolve_tipologia_lookup_column(row: &Value) -> Option<String> {
    for name in [
        "TipologiaSocio",
        "TIPOLOGIASOCIO",
        "TipoSocio",
        "TIPOSOCIO",
        "Tipologia",
        "TIPOLOGIA",
        "Descrizione",
        "Nome",
    ] {
        if row.get(name).is_some() {
            return Some(name.to_string());
        }
    }

    if let Some(obj) = row.as_object() {
        for (key, val) in obj {
            let lower = key.to_lowercase();
            if lower.contains("id") {
                continue;
            }
            if !json_to_string(val).trim().is_empty() {
                return Some(key.clone());
            }
        }
    }

    None
}

/// Converte un valore JSON Supabase in stringa
pub fn json_to_string(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(f) = n.as_f64() {
                if f.fract() == 0.0 {
                    (f as i64).to_string()
                } else {
                    f.to_string()
                }
            } else {
                n.to_string()
            }
        }
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        _ => val.to_string(),
    }
}

/// Estrae un campo dalla riga Supabase (nomi colonna PascalCase)
pub fn get_field(row: &Value, name: &str) -> String {
    row.get(name)
        .map(json_to_string)
        .unwrap_or_default()
}

/// Legge un campo booleano Supabase come stringa ("true"/"false" o "SI"/"NO")
pub fn get_bool_field(row: &Value, names: &[&str]) -> String {
    for name in names {
        if let Some(v) = row.get(*name) {
            match v {
                Value::Bool(b) => return b.to_string(),
                Value::Null => continue,
                Value::Number(n) => {
                    let truthy = n.as_i64().map(|i| i != 0).unwrap_or(false)
                        || n.as_f64().map(|f| f != 0.0).unwrap_or(false);
                    return if truthy {
                        "true".to_string()
                    } else {
                        "false".to_string()
                    };
                }
                _ => {
                    let s = json_to_string(v);
                    if !s.is_empty() {
                        return s;
                    }
                }
            }
        }
    }
    String::new()
}

/// Formatta un orario ISO (HH:MM:SS) in HH:MM
pub fn format_time_iso(time_str: &str) -> String {
    let trimmed = time_str.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(t) = NaiveTime::parse_from_str(trimmed, "%H:%M:%S") {
        return t.format("%H:%M").to_string();
    }
    if let Ok(t) = NaiveTime::parse_from_str(trimmed, "%H:%M") {
        return t.format("%H:%M").to_string();
    }
    trimmed.to_string()
}

/// Formatta una data ISO (yyyy-mm-dd) in formato italiano dd/mm/yyyy
pub fn format_date_iso(date_str: &str) -> String {
    let trimmed = date_str.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(date_part) = trimmed.split('T').next() {
        let parts: Vec<&str> = date_part.split('-').collect();
        if parts.len() == 3 {
            return format!("{}/{}/{}", parts[2], parts[1], parts[0]);
        }
    }
    trimmed.to_string()
}
