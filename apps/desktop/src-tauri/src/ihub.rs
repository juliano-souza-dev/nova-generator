//! Conexão autenticada Nova → iHub English (lado Nova).
//!
//! Segurança:
//! - O token pessoal de admin (`ihub_pat_...`, escopos `lessons:import` e
//!   `lessons:didactics`) é cadastrado só na tela de Configurações e fica
//!   no cofre do sistema operacional (keyring/Windows Credential Manager),
//!   serviço próprio `nova-generator-ihub`. Nunca vai para arquivo,
//!   localStorage, log, estado do modo IA ou mensagem de erro.
//! - O frontend só envia o token ao salvar/testar; depois de salvo, nenhum
//!   comando devolve o token — quem lê do cofre e faz HTTP é este módulo.
//! - URL base exige HTTPS (http só localhost/127.0.0.1/::1, p/ dev) e não
//!   pode conter usuário/senha/query/fragmento. Redirects só para
//!   https/localhost, no máximo 3.
//! - Erros são sanitizados: sem headers, sem corpo bruto do servidor e sem
//!   ecoar o token. Sem retry automático de import (duplicata é 409 do
//!   servidor e volta como resultado, sem enviar a didática).
//! - A lição nasce sempre `draft` no iHub (garantia do servidor); o Nova
//!   não tem rota nem escopo para publicar.

use serde::Serialize;
use serde_json::{json, Value};
use std::{fs, io::Read, path::PathBuf, time::Duration};
use tauri::Manager;
use url::Url;

#[cfg_attr(not(windows), allow(dead_code))]
const KEYRING_SERVICE: &str = "nova-generator-ihub";
#[cfg_attr(not(windows), allow(dead_code))]
const KEYRING_USER: &str = "ihub-personal-access-token";
const DEFAULT_BASE_URL: &str = "https://ihubenglish.com";
const CONFIG_FILE: &str = "ihub-connection.json";
const MAX_PACKAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_DIDACTICS_BYTES: usize = 25 * 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const NOT_CONNECTED: &str =
    "iHub não conectado: conecte o iHub nas Configurações (aba \"Conexão iHub\") antes de enviar.";

/* ---------------- validação pura (testável sem rede/cofre) ---------------- */

pub(crate) fn validate_base_url(input: &str) -> Result<String, String> {
    let text = input.trim();
    if text.is_empty() {
        return Err("Informe a URL base do iHub.".into());
    }
    let url = Url::parse(text).map_err(|_| "URL base inválida.".to_string())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("A URL base não pode conter usuário/senha.".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("A URL base não pode conter query nem fragmento.".into());
    }
    let host = url.host_str().ok_or("URL base sem host.")?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "::1");
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err(
            "A URL base precisa ser HTTPS (http só para localhost, em desenvolvimento).".into(),
        );
    }
    let path = url.path().trim_end_matches('/');
    Ok(format!("{}://{}{}", url.scheme(), url.authority(), path))
}

pub(crate) fn validate_token_format(token: &str) -> Result<String, String> {
    let token = token.trim();
    let valid = token.starts_with("ihub_pat_")
        && (20..=512).contains(&token.len())
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        // Nunca ecoar o valor recebido.
        return Err(
            "Token em formato inesperado: cole o token pessoal gerado no admin do iHub (começa com ihub_pat_)."
                .into(),
        );
    }
    Ok(token.to_string())
}

const SECRET_KEYS: &[&str] = &[
    "token",
    "apikey",
    "secret",
    "password",
    "authorization",
    "accesstoken",
    "refreshtoken",
    "credential",
    "credentials",
    "privatekey",
];

/// Campo com nome de segredo em qualquer nível (objetos e listas).
pub(crate) fn find_secret_field(value: &Value, path: &str) -> Option<String> {
    match value {
        Value::Array(items) => items.iter().enumerate().find_map(|(i, item)| {
            find_secret_field(item, &format!("{path}[{i}]"))
        }),
        Value::Object(map) => map.iter().find_map(|(key, child)| {
            let child_path = if path.is_empty() {
                key.clone()
            } else {
                format!("{path}.{key}")
            };
            let normalized: String = key
                .to_lowercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect();
            if SECRET_KEYS.contains(&normalized.as_str()) {
                Some(child_path)
            } else {
                find_secret_field(child, &child_path)
            }
        }),
        _ => None,
    }
}

fn bounded_string(value: Option<&Value>, max: usize) -> bool {
    matches!(value, Some(Value::String(s)) if !s.trim().is_empty() && s.chars().count() <= max)
}

fn cue_order(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(n)) if n.as_u64().is_some_and(|v| (1..=100_000).contains(&v)))
}

/// Espelho da validação do frontend: forma/tamanhos da didática e nenhum
/// campo secreto em qualquer nível. Campos extras são tolerados.
pub(crate) fn validate_didactics(value: &Value) -> Result<(), String> {
    if let Some(secret) = find_secret_field(value, "didactics") {
        return Err(format!(
            "campo secreto \"{secret}\" não entra pelo modo IA — o token do iHub fica só nas Configurações."
        ));
    }
    let bytes = serde_json::to_vec(value).map_err(|_| "didactics não é serializável.")?;
    if bytes.len() > MAX_DIDACTICS_BYTES {
        return Err("didactics excede o limite de 25 MB.".into());
    }
    let root = value
        .as_object()
        .ok_or("didactics precisa ser um objeto {moments:[...], dictation:{cueOrders:[...]}}.")?;
    let moments = root
        .get("moments")
        .and_then(Value::as_array)
        .ok_or("didactics.moments precisa ser uma lista.")?;
    if moments.len() > 200 {
        return Err("didactics.moments excede 200 itens.".into());
    }
    for (i, moment) in moments.iter().enumerate() {
        let at = format!("didactics.moments[{i}]");
        let moment = moment
            .as_object()
            .ok_or_else(|| format!("{at} precisa ser um objeto."))?;
        if !cue_order(moment.get("cueOrder")) {
            return Err(format!("{at}.cueOrder precisa ser inteiro >= 1."));
        }
        if !bounded_string(moment.get("expression"), 500) {
            return Err(format!("{at}.expression é obrigatória (até 500 caracteres)."));
        }
        if !bounded_string(moment.get("meaningPt"), 500) {
            return Err(format!("{at}.meaningPt é obrigatório (até 500 caracteres)."));
        }
        if !bounded_string(moment.get("explanation"), 4000) {
            return Err(format!("{at}.explanation é obrigatória (até 4000 caracteres)."));
        }
        if let Some(structure) = moment.get("structure") {
            if !structure.is_string() && !structure.is_object() {
                return Err(format!("{at}.structure precisa ser texto ou objeto."));
            }
        }
        let examples = moment
            .get("examples")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("{at}.examples precisa ser uma lista."))?;
        if examples.len() > 10 {
            return Err(format!("{at}.examples excede 10 itens."));
        }
        for (j, example) in examples.iter().enumerate() {
            let ex_at = format!("{at}.examples[{j}]");
            let example = example
                .as_object()
                .ok_or_else(|| format!("{ex_at} precisa ser um objeto {{en, pt}}."))?;
            if !bounded_string(example.get("en"), 1000) {
                return Err(format!("{ex_at}.en é obrigatório (até 1000 caracteres)."));
            }
            if !bounded_string(example.get("pt"), 1000) {
                return Err(format!("{ex_at}.pt é obrigatório (até 1000 caracteres)."));
            }
            if let Some(audio) = example.get("audioBase64") {
                let ok = matches!(audio, Value::String(s)
                    if s.len() <= 8 * 1024 * 1024
                        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=' | '\n' | '\r' | ' ')));
                if !ok {
                    return Err(format!("{ex_at}.audioBase64 inválido ou grande demais."));
                }
            }
        }
    }
    if let Some(dictation) = root.get("dictation") {
        let orders = dictation
            .get("cueOrders")
            .and_then(Value::as_array)
            .ok_or("didactics.dictation precisa ser {cueOrders:[...]}.")?;
        if orders.len() > 500 || !orders.iter().all(|v| cue_order(Some(v))) {
            return Err("didactics.dictation.cueOrders só aceita até 500 inteiros >= 1.".into());
        }
    }
    if let Some(review) = root.get("review") {
        if !review.is_object() {
            return Err("didactics.review precisa ser um objeto.".into());
        }
    }
    Ok(())
}

fn validate_package(value: &Value) -> Result<(), String> {
    if let Some(secret) = find_secret_field(value, "package") {
        return Err(format!(
            "campo secreto \"{secret}\" no pacote — o envio foi bloqueado."
        ));
    }
    if !value.is_object() {
        return Err("Pacote da lição inválido (esperado o JSON do export_package).".into());
    }
    let bytes = serde_json::to_vec(value).map_err(|_| "Pacote não é serializável.")?;
    if bytes.len() > MAX_PACKAGE_BYTES {
        return Err("Pacote da lição excede o limite de 10 MB.".into());
    }
    Ok(())
}

/// Espelho da validação de cues (frontend + servidor): 1..500 cues,
/// order sequencial, tempos relativos ao recorte e a regra do Juliano
/// (máx. 84 caracteres e 15 palavras por cue, EN e PT equivalente).
pub(crate) fn validate_cues(value: &Value) -> Result<(), String> {
    if let Some(secret) = find_secret_field(value, "cues") {
        return Err(format!(
            "campo secreto \"{secret}\" não entra pelo modo IA — o token do iHub fica só nas Configurações."
        ));
    }
    let cues = value
        .as_array()
        .ok_or("cues precisa ser uma lista de {order,startMs,endMs,textEn,textPt,speaker}.")?;
    if cues.is_empty() || cues.len() > 500 {
        return Err("cues precisa ter de 1 a 500 itens.".into());
    }
    let mut previous_start: i64 = -1;
    for (i, cue) in cues.iter().enumerate() {
        let at = format!("cues[{i}]");
        let cue = cue
            .as_object()
            .ok_or_else(|| format!("{at} precisa ser um objeto."))?;
        let order = cue.get("order").and_then(Value::as_u64);
        if order != Some((i + 1) as u64) {
            return Err(format!("{at}.order deve ser {} (sequencial a partir de 1).", i + 1));
        }
        let start = cue.get("startMs").and_then(Value::as_i64);
        let end = cue.get("endMs").and_then(Value::as_i64);
        match (start, end) {
            (Some(s), Some(e)) if s >= 0 && e > s && e - s <= 120_000 => {
                if s < previous_start {
                    return Err(format!("{at}.startMs volta no tempo (ordem cronológica)."));
                }
                previous_start = s;
            }
            _ => return Err(format!("{at} precisa de 0 <= startMs < endMs (até 120s).")),
        }
        for field in ["textEn", "textPt"] {
            let required = field == "textEn";
            match cue.get(field) {
                Some(Value::String(text)) if !text.trim().is_empty() => {
                    let text = text.trim();
                    if text.chars().count() > 84 {
                        return Err(format!(
                            "{at}.{field} passa de 84 caracteres — quebre a fala em 2+ cues."
                        ));
                    }
                    if text.split_whitespace().count() > 15 {
                        return Err(format!(
                            "{at}.{field} passa de 15 palavras — quebre a fala em 2+ cues."
                        ));
                    }
                }
                Some(Value::Null) | None if !required => {}
                _ => return Err(format!("{at}.{field} é obrigatório.")),
            }
        }
        match cue.get("speaker") {
            Some(Value::String(s)) if s.chars().count() <= 100 => {}
            Some(Value::Null) | None => {}
            _ => return Err(format!("{at}.speaker deve ser texto de até 100 caracteres ou nulo.")),
        }
    }
    Ok(())
}

/// Remove qualquer eco do token de um texto vindo do servidor.
fn scrub(text: &str, token: &str) -> String {
    let mut out = text.replace(token, "[oculto]");
    if out.len() > 300 {
        out.truncate(300);
    }
    out
}

/// Mensagem de erro HTTP sanitizada: só código conhecido do servidor e
/// texto curto sem o token; nunca headers nem corpo bruto.
fn http_error(status: u16, body: &Value, token: &str) -> String {
    let code = body
        .get("error")
        .and_then(Value::as_str)
        .filter(|c| {
            c.len() <= 64
                && c.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        })
        .map(|c| scrub(c, token));
    let detail = body
        .get("message")
        .and_then(Value::as_str)
        .map(|m| scrub(m.trim(), token))
        .filter(|m| !m.is_empty());
    let base = match status {
        401 => "Token do iHub inválido ou expirado. Gere um novo token no admin e salve nas Configurações.".to_string(),
        403 => "Token do iHub sem os escopos necessários (lessons:import e lessons:didactics).".to_string(),
        404 => "Rota do iHub não encontrada. Confira a URL base nas Configurações.".to_string(),
        409 => "O iHub recusou por conflito (409).".to_string(),
        413 => "O iHub recusou o payload por tamanho (413).".to_string(),
        422 | 400 => "O iHub recusou os dados enviados (validação do servidor).".to_string(),
        429 => "O iHub limitou as requisições (429). Aguarde e tente de novo manualmente.".to_string(),
        s if s >= 500 => format!("O iHub retornou erro interno ({s}). Tente de novo mais tarde."),
        s => format!("O iHub retornou HTTP {s}."),
    };
    match (code, detail) {
        (Some(code), Some(detail)) => format!("{base} [{code}] {detail}"),
        (Some(code), None) => format!("{base} [{code}]"),
        (None, Some(detail)) if status == 400 || status == 422 => format!("{base} {detail}"),
        _ => base,
    }
}

/* ---------------- cofre (keyring) + URL base ---------------- */

#[cfg(windows)]
fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|_| "Não foi possível acessar o cofre de credenciais do Windows.".to_string())
}

#[cfg(windows)]
fn store_token(token: &str) -> Result<(), String> {
    keyring_entry()?
        .set_password(token)
        .map_err(|_| "Não foi possível guardar o token no cofre do Windows.".to_string())
}

#[cfg(not(windows))]
fn store_token(_token: &str) -> Result<(), String> {
    Err("O cofre de credenciais do iHub está disponível no Windows (keyring).".into())
}

#[cfg(windows)]
fn load_token() -> Result<Option<String>, String> {
    match keyring_entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Não foi possível ler o token do cofre do Windows.".into()),
    }
}

#[cfg(not(windows))]
fn load_token() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(windows)]
fn delete_token() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Não foi possível remover o token do cofre do Windows.".into()),
    }
}

#[cfg(not(windows))]
fn delete_token() -> Result<(), String> {
    Ok(())
}

fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "Diretório de dados do aplicativo indisponível.".to_string())?;
    fs::create_dir_all(&dir).map_err(|_| "Não foi possível preparar o diretório de dados.".to_string())?;
    Ok(dir.join(CONFIG_FILE))
}

/// Só a URL base (não secreta) fica em arquivo; o token, só no cofre.
fn load_base_url(app: &tauri::AppHandle) -> String {
    let Ok(path) = config_path(app) else {
        return DEFAULT_BASE_URL.to_string();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return DEFAULT_BASE_URL.to_string();
    };
    serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.get("baseUrl").and_then(Value::as_str).map(str::to_string))
        .and_then(|url| validate_base_url(&url).ok())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string())
}

fn save_base_url(app: &tauri::AppHandle, base_url: &str) -> Result<(), String> {
    let path = config_path(app)?;
    let content = serde_json::to_string_pretty(&json!({ "baseUrl": base_url }))
        .map_err(|_| "Não foi possível serializar a configuração do iHub.".to_string())?;
    crate::fsutil::atomic_write(&path, content.as_bytes())
        .map_err(|_| "Não foi possível salvar a URL base do iHub.".to_string())
}

/* ---------------- HTTP autenticado (só backend) ---------------- */

fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .user_agent("NovaGenerator/0.1 (+ihub-integration)")
        // Redirect só para https (ou http localhost em dev), no máximo 3:
        // o header Authorization nunca segue para destino inseguro.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
            if attempt.previous().len() >= 3 {
                attempt.error("redirects demais")
            } else if url.scheme() == "https" || (url.scheme() == "http" && local) {
                attempt.follow()
            } else {
                attempt.error("redirect inseguro bloqueado")
            }
        }))
        .build()
        .map_err(|_| "Não foi possível preparar o cliente HTTP.".to_string())
}

/// Uma requisição, sem retry. Retorna (status, JSON) ou erro sanitizado.
fn request(
    base_url: &str,
    token: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<(u16, Value), String> {
    let client = http_client()?;
    let mut builder = client
        .request(method, format!("{base_url}{path}"))
        .bearer_auth(token)
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(body) = body {
        builder = builder.json(body);
    }
    let response = builder.send().map_err(|e| {
        if e.is_timeout() {
            "Tempo esgotado falando com o iHub. Confira a conexão e tente de novo manualmente.".to_string()
        } else if e.is_connect() {
            "Não foi possível conectar ao iHub. Confira a URL base e a internet.".to_string()
        } else {
            "Falha de rede falando com o iHub (sem retry automático).".to_string()
        }
    })?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Falha lendo a resposta do iHub.".to_string())?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err("Resposta do iHub grande demais; envio abortado.".into());
    }
    if bytes.is_empty() {
        return Ok((status, Value::Null));
    }
    let parsed: Value = serde_json::from_slice(&bytes)
        .map_err(|_| format!("Resposta do iHub não é JSON válido (HTTP {status})."))?;
    Ok((status, parsed))
}

fn lesson_id_value(body: &Value) -> Option<Value> {
    match body.get("lessonId") {
        Some(Value::Number(n)) => Some(Value::Number(n.clone())),
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 128 => Some(Value::String(s.clone())),
        _ => None,
    }
}

fn short_string(body: &Value, key: &str, max: usize) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.chars().count() <= max)
        .map(str::to_string)
}

/// Contagens da didática: só números/strings curtas de primeiro nível.
fn sanitize_counts(body: &Value) -> Option<Value> {
    let map = body.as_object()?;
    let mut out = serde_json::Map::new();
    for (key, value) in map {
        match value {
            Value::Number(_) | Value::Bool(_) => {
                out.insert(key.clone(), value.clone());
            }
            Value::String(s) if s.chars().count() <= 128 => {
                out.insert(key.clone(), value.clone());
            }
            _ => {}
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

/* ---------------- comandos Tauri ---------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IhubConnectionStatus {
    connected: bool,
    base_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IhubPing {
    ok: bool,
    user: Value,
    scopes: Vec<String>,
    base_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IhubSendResult {
    status: String,
    lesson_id: Option<Value>,
    slug: Option<String>,
    title: Option<String>,
    lesson_status: Option<String>,
    admin_url: Option<String>,
    message: String,
    didactics: Option<Value>,
    didactics_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IhubCuesResult {
    status: String,
    lesson_id: Option<Value>,
    admin_url: Option<String>,
    message: String,
    cues: Option<Value>,
    didactics: Option<Value>,
    didactics_error: Option<String>,
}

fn status_of(app: &tauri::AppHandle) -> Result<IhubConnectionStatus, String> {
    Ok(IhubConnectionStatus {
        connected: load_token()?.is_some(),
        base_url: load_base_url(app),
    })
}

#[tauri::command]
pub fn ihub_connection_status(app: tauri::AppHandle) -> Result<IhubConnectionStatus, String> {
    status_of(&app)
}

/// Salva URL base e, se um token foi digitado, o token no cofre. Sem token
/// digitado, mantém o já salvo (troca só a URL). Resposta sem segredo.
#[tauri::command]
pub fn ihub_save_connection(
    app: tauri::AppHandle,
    base_url: String,
    token: Option<String>,
) -> Result<IhubConnectionStatus, String> {
    let base_url = validate_base_url(&base_url)?;
    match token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(raw) => {
            let token = validate_token_format(raw)?;
            store_token(&token)?;
        }
        None => {
            if load_token()?.is_none() {
                return Err("Cole o token pessoal do iHub para conectar.".into());
            }
        }
    }
    save_base_url(&app, &base_url)?;
    status_of(&app)
}

/// Ping autenticado. Com token digitado testa ele (sem salvar); sem, usa o
/// do cofre. Mostra nome/email/escopos — nunca o token.
#[tauri::command]
pub async fn ihub_test_connection(
    _app: tauri::AppHandle,
    base_url: String,
    token: Option<String>,
) -> Result<IhubPing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base_url = validate_base_url(&base_url)?;
        let token = match token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            Some(raw) => validate_token_format(raw)?,
            None => load_token()?.ok_or(NOT_CONNECTED)?,
        };
        let (status, body) = request(
            &base_url,
            &token,
            reqwest::Method::GET,
            "/api/v1/integrations/nova/ping",
            None,
        )?;
        if status != 200 {
            return Err(http_error(status, &body, &token));
        }
        let user = body.get("user").cloned().unwrap_or_else(|| json!({}));
        let name = short_string(&user, "name", 200).unwrap_or_default();
        let email = short_string(&user, "email", 320).unwrap_or_default();
        let scopes = body
            .get("scopes")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| s.len() <= 64)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Ok(IhubPing {
            ok: body.get("ok").and_then(Value::as_bool).unwrap_or(true),
            user: json!({ "name": name, "email": email }),
            scopes,
            base_url,
        })
    })
    .await
    .map_err(|_| "Falha interna testando a conexão com o iHub.".to_string())?
}

#[tauri::command]
pub fn ihub_disconnect(app: tauri::AppHandle) -> Result<IhubConnectionStatus, String> {
    delete_token()?;
    status_of(&app)
}

/// Importa o pacote como lição draft e, se houver didática e o import
/// criar (201), envia a didática. Duplicata (409) volta como resultado
/// "duplicate" e a didática NÃO é enviada. Sem retry automático.
#[tauri::command]
pub async fn ihub_send_lesson(
    app: tauri::AppHandle,
    package: Value,
    didactics: Option<Value>,
) -> Result<IhubSendResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_package(&package)?;
        if let Some(didactics) = &didactics {
            validate_didactics(didactics)?;
        }
        let base_url = load_base_url(&app);
        let token = load_token()?.ok_or(NOT_CONNECTED)?;

        let (status, body) = request(
            &base_url,
            &token,
            reqwest::Method::POST,
            "/api/v1/integrations/nova/lessons/import",
            Some(&package),
        )?;
        if status == 409 {
            return Ok(IhubSendResult {
                status: "duplicate".into(),
                lesson_id: lesson_id_value(&body),
                slug: short_string(&body, "slug", 200),
                title: short_string(&body, "title", 300),
                lesson_status: short_string(&body, "status", 64),
                admin_url: short_string(&body, "adminUrl", 1000),
                message:
                    "Esta lição já existe no iHub (duplicata bloqueada; didática não enviada)."
                        .into(),
                didactics: None,
                didactics_error: None,
            });
        }
        if status != 201 {
            return Err(http_error(status, &body, &token));
        }
        let lesson_id = lesson_id_value(&body);
        let mut result = IhubSendResult {
            status: "created".into(),
            lesson_id: lesson_id.clone(),
            slug: short_string(&body, "slug", 200),
            title: short_string(&body, "title", 300),
            lesson_status: short_string(&body, "status", 64),
            admin_url: short_string(&body, "adminUrl", 1000),
            message: "Lição criada como rascunho no iHub. Valide e publique no admin.".into(),
            didactics: None,
            didactics_error: None,
        };
        if let Some(didactics) = &didactics {
            let id_segment = match &lesson_id {
                Some(Value::Number(n)) => n.to_string(),
                Some(Value::String(s))
                    if s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
                {
                    s.clone()
                }
                _ => {
                    result.didactics_error = Some(
                        "Lição criada como rascunho, mas o iHub não devolveu o id para enviar a didática. Não reenvie o import (viraria duplicata)."
                            .into(),
                    );
                    return Ok(result);
                }
            };
            let path = format!("/api/v1/integrations/nova/lessons/{id_segment}/didactics");
            match request(&base_url, &token, reqwest::Method::POST, &path, Some(didactics)) {
                Ok((200 | 201, counts)) => {
                    result.didactics = sanitize_counts(&counts);
                    result.message =
                        "Lição criada como rascunho no iHub, com didática. Valide e publique no admin."
                            .into();
                }
                Ok((status, body)) => {
                    result.didactics_error = Some(format!(
                        "Lição criada como rascunho, mas a didática foi recusada: {} Não reenvie o import (viraria duplicata).",
                        http_error(status, &body, &token)
                    ));
                }
                Err(error) => {
                    result.didactics_error = Some(format!(
                        "Lição criada como rascunho, mas a didática falhou: {error} Não reenvie o import (viraria duplicata)."
                    ));
                }
            }
        }
        Ok(result)
    })
    .await
    .map_err(|_| "Falha interna enviando a lição ao iHub.".to_string())?
}

/// Troca só o formato (ML guided on/off) de uma lesson draft existente,
/// sem reimportar (op set_ml_guided do modo IA, 22/12/2026).
#[tauri::command]
pub async fn ihub_set_lesson_format(
    app: tauri::AppHandle,
    lesson_id: String,
    guided: bool,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if lesson_id.is_empty()
            || !lesson_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("lessonId inválido.".into());
        }
        let base_url = load_base_url(&app);
        let token = load_token()?.ok_or(NOT_CONNECTED)?;
        let payload = json!({ "guided_explore_enabled": guided });
        let path = format!("/api/v1/integrations/nova/lessons/{lesson_id}/didactics");
        let (status, body) = request(&base_url, &token, reqwest::Method::POST, &path, Some(&payload))?;
        if status == 200 || status == 201 {
            Ok(json!({ "lessonId": lesson_id, "guidedExploreEnabled": guided }))
        } else {
            Err(http_error(status, &body, &token))
        }
    })
    .await
    .map_err(|_| "Falha interna trocando o formato da lição.".to_string())?
}

/// Corrige as cues de uma lição DRAFT existente (op update_ihub_cues)
/// e, se houver didática, reaplica em seguida (moments/ditado/revisão
/// com os cueOrders novos). Publicada volta 409 do servidor e vira
/// erro sanitizado — nunca publica, nunca duplica, sem retry. Se as
/// cues entrarem e a didática falhar, o resultado traz o erro da
/// didática com as contagens das cues (reenviar a op é idempotente).
#[tauri::command]
pub async fn ihub_update_lesson_cues(
    app: tauri::AppHandle,
    lesson_id: String,
    cues: Value,
    didactics: Option<Value>,
) -> Result<IhubCuesResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if lesson_id.is_empty()
            || !lesson_id.chars().all(|c| c.is_ascii_digit())
            || lesson_id.starts_with('0')
        {
            return Err("lessonId inválido (id numérico da lição draft no iHub).".into());
        }
        validate_cues(&cues)?;
        if let Some(didactics) = &didactics {
            validate_didactics(didactics)?;
        }
        let base_url = load_base_url(&app);
        let token = load_token()?.ok_or(NOT_CONNECTED)?;
        let payload = json!({ "cues": cues });
        let path = format!("/api/v1/integrations/nova/lessons/{lesson_id}/cues");
        let (status, body) = request(&base_url, &token, reqwest::Method::POST, &path, Some(&payload))?;
        if status != 200 && status != 201 {
            return Err(if status == 409 {
                "O iHub recusou a correção (409): a lição não está em rascunho (draft) — lição publicada não é alterada por aqui.".to_string()
            } else {
                http_error(status, &body, &token)
            });
        }
        let mut result = IhubCuesResult {
            status: "updated".into(),
            lesson_id: lesson_id_value(&body)
                .or_else(|| lesson_id.parse::<u64>().ok().map(|n| json!(n))),
            admin_url: short_string(&body, "adminUrl", 1000),
            message: "Cues da lição (rascunho) corrigidas no iHub. Valide e publique no admin.".into(),
            cues: sanitize_counts(&body),
            didactics: None,
            didactics_error: None,
        };
        if let Some(didactics) = &didactics {
            let path = format!("/api/v1/integrations/nova/lessons/{lesson_id}/didactics");
            match request(&base_url, &token, reqwest::Method::POST, &path, Some(didactics)) {
                Ok((200 | 201, counts)) => {
                    result.didactics = sanitize_counts(&counts);
                    result.message =
                        "Cues corrigidas e didática reaplicada na lição (rascunho) no iHub. Valide e publique no admin."
                            .into();
                }
                Ok((status, body)) => {
                    result.didactics_error = Some(format!(
                        "Cues corrigidas, mas a didática foi recusada: {} Reenvie a op update_ihub_cues com a didática corrigida (idempotente).",
                        http_error(status, &body, &token)
                    ));
                }
                Err(error) => {
                    result.didactics_error = Some(format!(
                        "Cues corrigidas, mas a didática falhou: {error} Reenvie a op update_ihub_cues (idempotente)."
                    ));
                }
            }
        }
        Ok(result)
    })
    .await
    .map_err(|_| "Falha interna corrigindo as cues da lição no iHub.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_exige_https_e_sem_credenciais() {
        assert_eq!(
            validate_base_url("https://ihubenglish.com/").unwrap(),
            "https://ihubenglish.com"
        );
        assert_eq!(
            validate_base_url("http://localhost:3000").unwrap(),
            "http://localhost:3000"
        );
        assert!(validate_base_url("http://ihubenglish.com").is_err());
        assert!(validate_base_url("https://user:pass@ihubenglish.com").is_err());
        assert!(validate_base_url("https://ihubenglish.com/?x=1").is_err());
        assert!(validate_base_url("não é url").is_err());
    }

    #[test]
    fn token_formato_basico_sem_ecoar_valor() {
        assert!(validate_token_format("ihub_pat_abcDEF123456").is_ok());
        let err = validate_token_format("segredo-qualquer").unwrap_err();
        assert!(!err.contains("segredo-qualquer"));
        assert!(validate_token_format("ihub_pat_curto").is_err());
        assert!(validate_token_format("ihub_pat_com espaco no meio aqui").is_err());
    }

    #[test]
    fn segredo_em_qualquer_nivel_e_rejeitado() {
        let didactics = json!({
            "moments": [{
                "cueOrder": 1, "expression": "take", "meaningPt": "pegar",
                "explanation": "...", "examples": [{"en": "Take it.", "pt": "Pega."}],
                "apiKey": "x"
            }]
        });
        assert!(validate_didactics(&didactics).is_err());
        let nested = json!({ "review": { "nested": [{ "access_token": "x" }] }, "moments": [] });
        assert_eq!(
            find_secret_field(&nested, "didactics").as_deref(),
            Some("didactics.review.nested[0].access_token")
        );
    }

    #[test]
    fn didactics_valida_e_tolerante_a_extras() {
        let didactics = json!({
            "moments": [{
                "cueOrder": 2, "expression": "while", "meaningPt": "enquanto",
                "explanation": "Liga duas ações ao mesmo tempo.",
                "structure": "while + sujeito + verbo",
                "examples": [{"en": "Wait while I cook.", "pt": "Espera enquanto eu cozinho."}],
                "extraDoServidor": true
            }],
            "dictation": { "cueOrders": [1, 2] },
            "review": { "fromMoments": true }
        });
        assert!(validate_didactics(&didactics).is_ok());
        assert!(validate_didactics(&json!({ "moments": [{ "cueOrder": 0 }] })).is_err());
        assert!(validate_didactics(&json!({ "dictation": { "cueOrders": [1] } })).is_err());
    }

    #[test]
    fn cues_validas_e_limites_da_regra() {
        let ok = json!([
            { "order": 1, "startMs": 0, "endMs": 1800, "textEn": "Wait, what?",
              "textPt": "Espera, o quê?", "speaker": "Mike" },
            { "order": 2, "startMs": 1800, "endMs": 3400, "textEn": "You heard me.",
              "textPt": null, "speaker": null }
        ]);
        assert!(validate_cues(&ok).is_ok());
        // Ordem fora da sequência, cue longa (84 chars) e segredo rejeitam.
        let bad_order = json!([{ "order": 2, "startMs": 0, "endMs": 1000, "textEn": "Hi." }]);
        assert!(validate_cues(&bad_order).is_err());
        let long = json!([{ "order": 1, "startMs": 0, "endMs": 9000,
            "textEn": "a".repeat(85) }]);
        assert!(validate_cues(&long).is_err());
        let secret = json!([{ "order": 1, "startMs": 0, "endMs": 1000,
            "textEn": "Hi.", "token": "ihub_pat_nao-pode" }]);
        assert!(validate_cues(&secret).is_err());
        assert!(validate_cues(&json!([])).is_err());
    }

    #[test]
    fn erro_http_sanitizado_sem_token() {
        let token = "ihub_pat_abcDEF123456";
        let body = json!({ "error": "invalid_token", "message": format!("token {token} recusado") });
        let message = http_error(401, &body, token);
        assert!(!message.contains(token));
        assert!(message.contains("inválido ou expirado"));
    }
}
