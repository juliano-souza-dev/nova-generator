use std::{
    ffi::OsStr,
    io::Read,
    process::{Child, Command, ExitStatus, Output, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// CREATE_NO_WINDOW: filho de console sem abrir janela de terminal.
/// O Nova é GUI (windows_subsystem = "windows", sem console próprio):
/// qualquer filho de console spawnado sem esta flag ganha uma janela
/// de terminal visível no Windows — foi o "abrindo e fechando vários
/// terminais" relatado pelo Juliano (o tasklist do antigo status da IA local,
/// chamado em polling, piscava a cada poucos segundos).
/// TODO Command que sai do Nova passa por aqui — direto via
/// `hidden_command` ou chamando `hide_console` num Command já montado.
pub(crate) fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

/// Launch a native tool without opening a separate console window on Windows.
/// Output and progress remain owned by the application.
pub(crate) fn hidden_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    // Filhos nunca leem do terminal: sem isso, ffmpeg/yt-dlp podem ficar
    // esperando confirmação de overwrite numa GUI sem console.
    command.stdin(Stdio::null());
    hide_console(&mut command);
    command
}

// ---------------------------------------------------------------------------
// Timeouts de processos filhos
//
// Sem teto, um yt-dlp/Whisper/FFmpeg travado (rede morta, modelo corrompido,
// arquivo patológico) segurava a tarefa para sempre: a UI ficava "processando"
// sem erro e sem saída além de fechar o app. Os valores abaixo são generosos
// de propósito — o objetivo é matar processo pendurado, não apressar trabalho
// legítimo em máquina/conexão lenta.
// ---------------------------------------------------------------------------

/// Download de vídeo completo pelo yt-dlp (cache e importação direta).
pub(crate) const YTDLP_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Consulta de metadados (--dump-single-json); o --socket-timeout já limita
/// cada socket, isto limita o processo inteiro (retries do extrator etc.).
pub(crate) const YTDLP_INSPECT_TIMEOUT: Duration = Duration::from_secs(120);
/// Sondagem rápida de executável (--version).
pub(crate) const TOOL_PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// Extração/conversão de áudio pelo FFmpeg quando a duração é desconhecida.
pub(crate) const FFMPEG_EXTRACT_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Timeout da transcrição local (Faster-Whisper): base para baixar/carregar o
/// modelo na primeira execução + margem proporcional à duração do áudio
/// (CPU int8 pode ficar bem abaixo do tempo real com modelos grandes).
/// Duração desconhecida cai no teto mínimo de 30 min.
pub(crate) fn transcription_timeout(audio_duration_ms: Option<u64>) -> Duration {
    const BASE: Duration = Duration::from_secs(10 * 60);
    const MINIMUM: Duration = Duration::from_secs(30 * 60);
    match audio_duration_ms {
        Some(duration_ms) => BASE
            .saturating_add(Duration::from_millis(duration_ms.saturating_mul(5)))
            .max(MINIMUM),
        None => MINIMUM,
    }
}

/// Mata o filho e, no Windows, a árvore dele (yt-dlp gera ffmpeg no merge;
/// matar só o yt-dlp deixaria o ffmpeg órfão segurando o arquivo parcial).
/// Fora do Windows mata só o filho direto — não há grupo de processos
/// dedicado, e sinalizar o grupo do próprio app seria pior.
pub(crate) fn kill_child_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let _ = hidden_command("taskkill")
            .args(["/PID", pid.as_str(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn cancelled() -> bool {
    crate::nova_runtime::dependency_queue::cancel_requested()
}

/// Aguarda o filho com teto de tempo. Ao expirar (ou ao detectar o
/// cancelamento do usuário, quando `cancellable`), mata a árvore do processo
/// e devolve erro claro em vez de esperar para sempre.
///
/// `cancellable` só deve ser usado por operações que chamaram
/// `dependency_queue::begin_operation`/`begin_tracked_operation` — a flag de
/// cancelamento é global e pode estar residual de outra operação.
pub(crate) fn wait_with_timeout(
    child: &mut Child,
    timeout: Duration,
    label: &str,
    cancellable: bool,
) -> Result<ExitStatus, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => return Err(format!("Falha ao aguardar {label}: {error}")),
        }
        if cancellable && cancelled() {
            kill_child_tree(child);
            return Err(format!("{label} cancelado pelo usuário."));
        }
        if Instant::now() >= deadline {
            kill_child_tree(child);
            return Err(format!(
                "{label} excedeu o tempo limite de {} min e foi interrompido. \
                 Verifique a conexão e tente novamente; se persistir, tente um trecho menor.",
                timeout.as_secs() / 60
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Equivalente a `Command::output()` com timeout: captura stdout/stderr em
/// threads leitoras (sem isso o filho trava ao encher o pipe) e mata a árvore
/// ao expirar. As leitoras gravam em buffers compartilhados e não são
/// aguardadas indefinidamente: um neto que herdou o pipe não pode travar o
/// retorno depois que o filho morreu.
pub(crate) fn output_with_timeout(
    command: &mut Command,
    timeout: Duration,
    label: &str,
    cancellable: bool,
) -> Result<Output, String> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    // Mesmo se o chamador montou o Command na mão, nunca abre terminal.
    hide_console(command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar {label}: {error}"))?;

    fn drain<R: Read + Send + 'static>(mut pipe: Option<R>) -> Arc<Mutex<Vec<u8>>> {
        let buffer = Arc::new(Mutex::new(Vec::new()));
        if let Some(mut reader) = pipe.take() {
            let sink = Arc::clone(&buffer);
            std::thread::spawn(move || {
                let mut chunk = [0_u8; 8192];
                loop {
                    match reader.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => {
                            if let Ok(mut guard) = sink.lock() {
                                guard.extend_from_slice(&chunk[..read]);
                            }
                        }
                    }
                }
            });
        }
        buffer
    }

    let stdout_buffer = drain(child.stdout.take());
    let stderr_buffer = drain(child.stderr.take());
    let status = wait_with_timeout(&mut child, timeout, label, cancellable)?;

    // Graça curta para as leitoras drenarem o restante do pipe após a morte
    // do filho; depois disso devolve o que já foi capturado.
    let grace_deadline = Instant::now() + Duration::from_secs(2);
    let snapshot = |buffer: &Arc<Mutex<Vec<u8>>>| {
        buffer.lock().map(|guard| guard.clone()).unwrap_or_default()
    };
    let mut stdout = snapshot(&stdout_buffer);
    let mut stderr = snapshot(&stderr_buffer);
    while Instant::now() < grace_deadline {
        std::thread::sleep(Duration::from_millis(20));
        let next_stdout = snapshot(&stdout_buffer);
        let next_stderr = snapshot(&stderr_buffer);
        if next_stdout.len() == stdout.len() && next_stderr.len() == stderr.len() {
            break;
        }
        stdout = next_stdout;
        stderr = next_stderr;
    }

    Ok(Output { status, stdout, stderr })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transcription_timeout_scales_with_duration() {
        assert_eq!(transcription_timeout(None), Duration::from_secs(30 * 60));
        // Clipe curto: vale o mínimo (download/carga do modelo).
        assert_eq!(transcription_timeout(Some(60_000)), Duration::from_secs(30 * 60));
        // 10 min de áudio: 10 min de base + 5x a duração.
        assert_eq!(transcription_timeout(Some(600_000)), Duration::from_secs(60 * 60));
    }

    #[cfg(unix)]
    #[test]
    fn output_with_timeout_kills_hung_child() {
        let mut command = hidden_command("sleep");
        command.arg("30");
        let started = Instant::now();
        let error = output_with_timeout(&mut command, Duration::from_millis(300), "o teste", false)
            .unwrap_err();
        assert!(error.contains("tempo limite"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn output_with_timeout_captures_output() {
        let mut command = hidden_command("printf");
        command.arg("ola");
        let output = output_with_timeout(&mut command, Duration::from_secs(10), "o teste", false)
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"ola");
    }
}
