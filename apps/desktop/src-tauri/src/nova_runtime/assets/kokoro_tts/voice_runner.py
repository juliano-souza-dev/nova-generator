"""JSON-lines worker for Kokoro-82M preset voices (kokoro-onnx, CPU, offline).

The model files (kokoro-v1.0.onnx + voices-v1.0.bin) are downloaded once by
the Nova installer; synthesis itself never touches the network. Voice ids
follow the Kokoro catalog: pf_dora/pm_alex/pm_santa (pt-BR), af_*/am_*
(en-US) and bf_*/bm_* (en-GB).
"""
import contextlib
import json
import os
import re
import sys
import traceback
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from text_normalization import normalize_text
except ImportError:
    def normalize_text(text, language, dictionary_path=None):
        return text

# Kokoro voices work best with sentence-sized inputs.
MAX_CHUNK_CHARS = 260


def split_sentences(text: str, max_chars: int = MAX_CHUNK_CHARS):
    sentences = [part.strip() for part in re.split(r"(?<=[.!?…])\s+", text.strip()) if part.strip()]
    chunks, current = [], ""
    for sentence in sentences or [text.strip()]:
        while len(sentence) > max_chars:
            cut = sentence.rfind(" ", 0, max_chars)
            cut = cut if cut > 0 else max_chars
            chunks.append(sentence[:cut].strip())
            sentence = sentence[cut:].strip()
        if current and len(current) + 1 + len(sentence) > max_chars:
            chunks.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        chunks.append(current)
    return [chunk for chunk in chunks if chunk]


def handle_request(kokoro, request: dict, set_stage) -> dict:
    if request.get("operation") != "synthesize":
        raise ValueError("Operação Kokoro desconhecida: " + str(request.get("operation")))
    text = str(request["text"]).strip()
    if not text:
        raise ValueError("O texto para sintetização não pode estar vazio.")
    voice = str(request.get("voice") or "").strip()
    if not voice:
        raise ValueError("Selecione uma voz pronta do Kokoro.")
    language = str(request.get("language") or "pt-br").strip().lower()
    speed = float(request.get("speed") or 1.0)
    speed = min(2.0, max(0.5, speed))
    if request.get("normalize_text", True):
        text = normalize_text(text, language, request.get("pronunciation_dictionary"))
    chunks = split_sentences(text)
    generated, sample_rate = [], None
    for index, chunk in enumerate(chunks):
        set_stage(f"voice_generation_chunk_{index + 1}_of_{len(chunks)}")
        with contextlib.redirect_stdout(sys.stderr):
            samples, chunk_rate = kokoro.create(chunk, voice=voice, speed=speed, lang=language)
        if sample_rate is not None and int(chunk_rate) != int(sample_rate):
            raise RuntimeError("O Kokoro retornou taxas de amostragem diferentes entre trechos.")
        sample_rate = int(chunk_rate)
        generated.append(np.asarray(samples, dtype=np.float32))
        if index + 1 < len(chunks):
            generated.append(np.zeros(int(sample_rate * 0.15), dtype=np.float32))
    waveform = np.concatenate(generated) if generated else np.array([], dtype=np.float32)
    set_stage("audio_file_writing")
    output = Path(request["output_path"]).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output), waveform, sample_rate)
    return {
        "status": "completed",
        "output_path": str(output),
        "sample_rate": sample_rate,
        "chunks": len(chunks),
        "voice": voice,
        "language": language,
    }


def main() -> int:
    if len(sys.argv) != 3:
        print("Usage: voice_runner.py <model-directory> <profile-directory>", file=sys.stderr)
        return 2
    model_dir = Path(sys.argv[1]).resolve()
    stage = "runtime_initialization"
    try:
        stage = "model_loading"
        from kokoro_onnx import Kokoro
        # NOVA_TTS_DEVICE=cpu forces the CPU provider; otherwise use CUDA
        # when the installed onnxruntime build offers it (the default CPU
        # wheel does not). The ONNX graph precision is fixed by the file.
        providers = None
        if os.environ.get("NOVA_TTS_DEVICE", "auto").strip().lower() != "cpu":
            try:
                import onnxruntime
                if "CUDAExecutionProvider" in onnxruntime.get_available_providers():
                    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
            except Exception:
                providers = None
        print(f"nova_tts_providers={providers or ['CPUExecutionProvider']}",
              file=sys.stderr, flush=True)
        with contextlib.redirect_stdout(sys.stderr):
            try:
                kokoro = Kokoro(
                    str(model_dir / "kokoro-v1.0.onnx"),
                    str(model_dir / "voices-v1.0.bin"),
                    providers=providers,
                ) if providers else Kokoro(
                    str(model_dir / "kokoro-v1.0.onnx"),
                    str(model_dir / "voices-v1.0.bin"),
                )
            except TypeError:
                # Older kokoro-onnx without the providers argument.
                kokoro = Kokoro(
                    str(model_dir / "kokoro-v1.0.onnx"),
                    str(model_dir / "voices-v1.0.bin"),
                )
    except Exception as error:
        print(json.dumps({
            "status": "error", "id": None, "operation": "startup", "stage": stage,
            "error_type": type(error).__name__, "error": str(error),
            "traceback": traceback.format_exc(),
        }, ensure_ascii=False), flush=True)
        return 1

    for line_number, raw in enumerate(sys.stdin, start=1):
        if not raw.strip():
            continue
        request, operation, stage = {}, "request_parsing", "request_parsing"
        try:
            request = json.loads(raw)
            if not isinstance(request, dict):
                raise TypeError("A solicitação recebida precisa ser um objeto JSON.")
            operation = str(request.get("operation") or "unknown")
            if operation == "shutdown":
                print(json.dumps({"status": "completed", "id": request.get("id"),
                                  "operation": "shutdown", "stage": "completed"},
                                 ensure_ascii=False), flush=True)
                return 0
            stage = "voice_generation"
            def set_stage(value):
                nonlocal stage
                stage = value
            response = handle_request(kokoro, request, set_stage)
            response.update({"id": request.get("id"), "operation": operation, "stage": "completed"})
        except Exception as error:
            response = {
                "status": "error",
                "id": request.get("id") if isinstance(request, dict) else None,
                "operation": operation, "stage": stage, "line": line_number,
                "error_type": type(error).__name__, "error": str(error),
                "traceback": traceback.format_exc(),
            }
        print(json.dumps(response, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
