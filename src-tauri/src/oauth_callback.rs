//! Ascolto locale per il ritorno del login Microsoft.
//!
//! Azure rimanda il browser a http://localhost:1420?code=...
//! In sviluppo quella porta è già usata da Vite, quindi questo modulo non parte.
//! Nell'app installata Vite non c'è: qui apriamo la porta, leggiamo il codice
//! e lo mandiamo alla schermata del report.

use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::Manager;
use url::Url;

const PORTA: u16 = 1420;
const ATTESA_MASSIMA: Duration = Duration::from_secs(10 * 60);

static LISTENER_ATTIVO: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static CODICE_GIA_INVIATO: AtomicBool = AtomicBool::new(false);
static AVVIO: Mutex<()> = Mutex::new(());

/// Avvia l'ascolto se la porta 1420 è libera (app installata).
/// Se la porta è occupata da Vite (sviluppo), non fa nulla.
pub fn ensure_listener(app: tauri::AppHandle) -> Result<(), String> {
    let _guard = AVVIO.lock().map_err(|_| "Lock OAuth non disponibile".to_string())?;

    if LISTENER_ATTIVO.load(Ordering::SeqCst) {
        return Ok(());
    }

    match TcpListener::bind(("127.0.0.1", PORTA)) {
        Ok(listener_v4) => {
            STOP.store(false, Ordering::SeqCst);
            CODICE_GIA_INVIATO.store(false, Ordering::SeqCst);
            LISTENER_ATTIVO.store(true, Ordering::SeqCst);

            spawn_accept_loop(listener_v4, app.clone());

            // Su Windows "localhost" a volte usa IPv6 (::1).
            if let Ok(listener_v6) = TcpListener::bind("[::1]:1420") {
                spawn_accept_loop(listener_v6, app);
            }

            println!("✓ Ascolto login Microsoft su http://localhost:1420");
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
            if cfg!(debug_assertions) {
                // In sviluppo Vite occupa già la porta e gestisce il ritorno OAuth.
                println!("ℹ️ Porta 1420 già in uso (sviluppo): il ritorno login resta a Vite");
                Ok(())
            } else {
                Err("La porta 1420 è occupata. Chiudi altre copie del programma e riprova il collegamento SharePoint.".to_string())
            }
        }
        Err(err) => Err(format!(
            "Impossibile aprire la porta 1420 per il login Microsoft: {err}"
        )),
    }
}

fn spawn_accept_loop(listener: TcpListener, app: tauri::AppHandle) {
    let _ = listener.set_nonblocking(true);
    thread::spawn(move || {
        let inizio = Instant::now();
        loop {
            if STOP.load(Ordering::SeqCst) || inizio.elapsed() > ATTESA_MASSIMA {
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => handle_client(stream, &app),
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
        LISTENER_ATTIVO.store(false, Ordering::SeqCst);
    });
}

fn handle_client(mut stream: TcpStream, app: &tauri::AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = [0u8; 16384];
    let n = match stream.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return,
    };
    if n == 0 {
        return;
    }

    let richiesta = String::from_utf8_lossy(&buf[..n]);
    let prima_riga = richiesta.lines().next().unwrap_or("");
    let percorso = prima_riga.split_whitespace().nth(1).unwrap_or("/");

    if percorso.starts_with("/favicon") {
        let _ = scrivi_risposta(&mut stream, "204 No Content", "");
        return;
    }

    let url = match Url::parse(&format!("http://localhost:{PORTA}{percorso}")) {
        Ok(u) => u,
        Err(_) => {
            let _ = scrivi_html(
                &mut stream,
                "Richiesta non valida",
                "Chiudi questa finestra e riprova il collegamento SharePoint.",
            );
            return;
        }
    };

    let mut code = None;
    let mut error = None;
    for (chiave, valore) in url.query_pairs() {
        if chiave == "code" {
            code = Some(valore.into_owned());
        } else if chiave == "error" {
            error = Some(valore.into_owned());
        }
    }

    if let Some(err) = error {
        let _ = app.emit_all("oauth-error", json!({ "error": err }));
        let _ = scrivi_html(
            &mut stream,
            "Accesso Microsoft non riuscito",
            "Chiudi questa finestra e riprova.",
        );
        return;
    }

    if let Some(code) = code {
        if !CODICE_GIA_INVIATO.swap(true, Ordering::SeqCst) {
            let _ = app.emit_all("oauth-code-received", json!({ "code": code }));
            chiudi_finestre_login(app);
            STOP.store(true, Ordering::SeqCst);
        }
        let _ = scrivi_html(
            &mut stream,
            "Login Microsoft ok",
            "Puoi chiudere questa finestra e tornare al report.",
        );
        return;
    }

    let _ = scrivi_html(
        &mut stream,
        "In attesa del login Microsoft",
        "Completa l'accesso nella finestra di Microsoft.",
    );
}

fn chiudi_finestre_login(app: &tauri::AppHandle) {
    for label in ["oauth-sharepoint-report", "oauth-auth", "auth-sharepoint-temp"] {
        if let Some(win) = app.get_window(label) {
            let _ = win.close();
        }
    }
}

fn scrivi_html(stream: &mut TcpStream, titolo: &str, messaggio: &str) -> std::io::Result<()> {
    let body = format!(
        "<!DOCTYPE html><html lang=\"it\"><head><meta charset=\"UTF-8\"><title>{titolo}</title></head>\
         <body style=\"font-family:Segoe UI,sans-serif;text-align:center;padding:40px;background:#1565c0;color:#fff\">\
         <h2>{titolo}</h2><p>{messaggio}</p></body></html>"
    );
    scrivi_risposta(stream, "200 OK", &body)
}

fn scrivi_risposta(stream: &mut TcpStream, stato: &str, body: &str) -> std::io::Result<()> {
    let risposta = format!(
        "HTTP/1.1 {stato}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(risposta.as_bytes())?;
    stream.flush()
}
