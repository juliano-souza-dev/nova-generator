"""JSON-lines worker for Chatterbox Multilingual pt-BR voice cloning.

Loads the dedicated Brazilian Portuguese finetune
(ResembleAI/Chatterbox-Multilingual-pt-br) from the local model directory
downloaded by the Nova installer; synthesis is fully offline. The reference
clip language should match the requested language_id, otherwise the output
can inherit the reference accent (upstream guidance); cfg_weight=0 reduces
that transfer for cross-language cloning.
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
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from text_normalization import normalize_text
except ImportError:
    def normalize_text(text, language, dictionary_path=None):
        return text

MAX_CHUNK_CHARS = 260
SUPPORTED_LANGUAGES = {
    "ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja",
    "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh",
}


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


def select_device() -> str:
    """NOVA_TTS_DEVICE: auto (default) | cpu | cuda. Forcing cpu wins.

    Chatterbox loads its own checkpoint dtype via from_local/from_pretrained
    and exposes no dtype knob; converting submodules to FP16 after load can
    break its conditionals, so precision is left to the checkpoint. GPU
    only activates when the installed PyTorch build ships CUDA.
    """
    forced = os.environ.get("NOVA_TTS_DEVICE", "auto").strip().lower()
    if forced == "cpu":
        return "cpu"
    if forced in ("cuda", "gpu") and not torch.cuda.is_available():
        print("nova_tts_device=cuda requested but unavailable; using cpu",
              file=sys.stderr, flush=True)
        return "cpu"
    return "cuda" if torch.cuda.is_available() else "cpu"


# Reference-audio conditionals are re-encoded by model.generate() on every
# chunk when audio_prompt_path is passed. Cache them per reference file so
# a persistent worker encodes the reference once per voice/exaggeration.
_CONDITIONALS_KEY = None


def prepare_conditionals_cached(model, reference_audio: Path, exaggeration: float) -> bool:
    """Encode reference conditionals once; False => caller passes the path."""
    global _CONDITIONALS_KEY
    prepare = getattr(model, "prepare_conditionals", None)
    if not callable(prepare):
        return False
    stat = reference_audio.stat()
    key = (str(reference_audio.resolve()), stat.st_mtime_ns, stat.st_size,
           round(float(exaggeration), 4))
    if key == _CONDITIONALS_KEY:
        return True
    try:
        with contextlib.redirect_stdout(sys.stderr):
            prepare(str(reference_audio.resolve()), exaggeration=float(exaggeration))
    except Exception as error:
        print(f"nova_tts_conditionals_cache_failed={error}", file=sys.stderr, flush=True)
        _CONDITIONALS_KEY = None
        return False
    _CONDITIONALS_KEY = key
    return True


def handle_request(model, profile_path: Path, request: dict, set_stage) -> dict:
    if request.get("profile_path"):
        profile_path = Path(str(request["profile_path"])).resolve()
    if request.get("operation") != "synthesize":
        raise ValueError("Operação Chatterbox desconhecida: " + str(request.get("operation")))
    text = str(request["text"]).strip()
    if not text:
        raise ValueError("O texto para sintetização não pode estar vazio.")
    language_id = str(request.get("language_id") or "pt").strip().lower()
    if language_id not in SUPPORTED_LANGUAGES:
        raise ValueError(f"Idioma não suportado pelo Chatterbox: {language_id}")
    reference_audio = Path(request.get("reference_audio") or profile_path / "reference.wav")
    if not reference_audio.is_file():
        raise ValueError("O perfil Chatterbox não contém o áudio de referência.")
    reference_language = str(request.get("reference_language") or "").strip().lower()
    # Cross-language cloning: reduce accent transfer from the reference.
    cfg_weight = float(request.get("cfg_weight", 0.5 if reference_language == language_id else 0.0))
    exaggeration = float(request.get("exaggeration", 0.5))
    seed = request.get("seed")
    if request.get("normalize_text", True):
        text = normalize_text(text, language_id, request.get("pronunciation_dictionary"))
    chunks = split_sentences(text)
    generated, sample_rate = [], int(getattr(model, "sr", 24000))
    conditionals_ready = prepare_conditionals_cached(model, reference_audio, exaggeration)
    for index, chunk in enumerate(chunks):
        set_stage(f"voice_generation_chunk_{index + 1}_of_{len(chunks)}")
        if seed is not None:
            torch.manual_seed(int(seed) + index)
            if torch.cuda.is_available():
                torch.cuda.manual_seed(int(seed) + index)
        generate_kwargs = {
            "language_id": language_id,
            "exaggeration": exaggeration,
            "cfg_weight": cfg_weight,
        }
        if not conditionals_ready:
            generate_kwargs["audio_prompt_path"] = str(reference_audio.resolve())
        with contextlib.redirect_stdout(sys.stderr), torch.inference_mode():
            wav = model.generate(chunk, **generate_kwargs)
        array = wav.detach().cpu().float().numpy() if hasattr(wav, "detach") else np.asarray(wav, dtype=np.float32)
        generated.append(np.asarray(array, dtype=np.float32).reshape(-1))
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
        "language": language_id,
    }


def main() -> int:
    if len(sys.argv) != 3:
        print("Usage: voice_runner.py <model-directory> <profile-directory>", file=sys.stderr)
        return 2
    model_dir = Path(sys.argv[1]).resolve()
    profile_path = Path(sys.argv[2]).resolve()
    stage = "runtime_initialization"
    try:
        stage = "model_loading"
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
        device = select_device()
        print(f"nova_tts_device={device}", file=sys.stderr, flush=True)
        with contextlib.redirect_stdout(sys.stderr):
            try:
                model = ChatterboxMultilingualTTS.from_local(ckpt_dir=str(model_dir), device=device)
            except Exception:
                # Older chatterbox-tts builds may only expose from_pretrained,
                # which downloads the general multilingual checkpoint to the
                # Hugging Face cache on first use.
                model = ChatterboxMultilingualTTS.from_pretrained(device=device)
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
            response = handle_request(model, profile_path, request, set_stage)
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
