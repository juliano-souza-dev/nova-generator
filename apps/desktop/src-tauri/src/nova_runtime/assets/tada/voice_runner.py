"""Local TADA 3B Multilingual worker, ported from Voicebox's Hume backend.

Voicebox source: https://github.com/jamiepine/voicebox
Voicebox is MIT licensed. This worker keeps Nova's one-shot JSON process contract.
All model assets must already exist locally; this file never downloads anything.
"""
from __future__ import annotations

import ctypes
import json
import os
import sys
import traceback
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

LANGUAGES = {"en", "ar", "ch", "de", "es", "fr", "it", "ja", "pl", "pt"}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def stage(message: str) -> None:
    print(f"[TADA] {message}", file=sys.stderr, flush=True)


def normalize_language(value: str) -> str:
    language = value.strip().lower()
    aliases = {"english": "en", "arabic": "ar", "chinese": "ch", "zh": "ch",
               "german": "de", "spanish": "es", "french": "fr",
               "italian": "it", "japanese": "ja", "polish": "pl",
               "portuguese": "pt"}
    language = aliases.get(language, language)
    if language not in LANGUAGES:
        raise ValueError("Idioma TADA inválido. Use en, ar, ch (chinês), de, es, fr, it, ja, pl ou pt.")
    return language


def install_dac_shim() -> None:
    """Port of Voicebox's lightweight DAC Snake1d compatibility shim."""
    import types
    import torch.nn as nn

    def snake(x: torch.Tensor, alpha: torch.Tensor) -> torch.Tensor:
        shape = x.shape
        x = x.reshape(shape[0], shape[1], -1)
        x = x + (alpha + 1e-9).reciprocal() * torch.sin(alpha * x).pow(2)
        return x.reshape(shape)

    class Snake1d(nn.Module):
        def __init__(self, channels: int):
            super().__init__()
            self.alpha = nn.Parameter(torch.ones(1, channels, 1))

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            return snake(x, self.alpha)

    try:
        import dac  # noqa: F401
        return
    except ImportError:
        pass

    modules = {
        "dac": types.ModuleType("dac"),
        "dac.nn": types.ModuleType("dac.nn"),
        "dac.nn.layers": types.ModuleType("dac.nn.layers"),
        "dac.model": types.ModuleType("dac.model"),
        "dac.model.dac": types.ModuleType("dac.model.dac"),
    }
    for name, module in modules.items():
        module.__package__ = name.rpartition(".")[0]
        if name in ("dac", "dac.nn", "dac.model"):
            module.__path__ = []
        sys.modules[name] = module
    modules["dac"].nn = modules["dac.nn"]
    modules["dac"].model = modules["dac.model"]
    modules["dac.nn"].layers = modules["dac.nn.layers"]
    modules["dac.model"].dac = modules["dac.model.dac"]
    modules["dac.nn.layers"].Snake1d = Snake1d
    modules["dac.nn.layers"].snake = snake
    modules["dac.model.dac"].Snake1d = Snake1d


def available_memory_bytes() -> int | None:
    if os.name == "nt":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]
        status = MEMORYSTATUSEX()
        status.dwLength = ctypes.sizeof(status)
        memory_status = ctypes.windll.kernel32.GlobalMemoryStatusEx
        memory_status.argtypes = [ctypes.POINTER(MEMORYSTATUSEX)]
        memory_status.restype = ctypes.c_bool
        if memory_status(ctypes.byref(status)):
            return int(status.ullAvailPhys)
        return None
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as info:
            for line in info:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
    except OSError:
        pass
    return None


def ensure_cpu_memory() -> None:
    available = available_memory_bytes()
    # The 3B model weights are ~7.6 GB in BF16. On this CPU-only path
    # inference uses FP32, requiring roughly twice the weight memory plus
    # codec/runtime overhead. Fail cleanly instead of letting Windows OOM.
    minimum = 20 * 1024 * 1024 * 1024
    if available is not None and available < minimum:
        raise MemoryError(
            "Memória RAM insuficiente para executar o TADA 3B em CPU. "
            f"Disponível: {available / (1024 ** 3):.1f} GB; recomendado: "
            "pelo menos 20 GB livres. O modelo permanece instalado e o Qwen continua disponível."
        )


def load_model(model_path: Path, tokenizer_path: Path, device: str):
    install_dac_shim()
    from tada.modules.aligner import AlignerConfig
    from tada.modules.tada import TadaConfig, TadaForCausalLM

    # TADA defaults to a gated Meta tokenizer. Voicebox redirects the
    # Aligner config to this ungated tokenizer mirror.
    AlignerConfig.tokenizer_name = str(tokenizer_path)
    dtype = torch.float32
    if device == "cuda":
        try:
            if torch.cuda.is_bf16_supported():
                dtype = torch.bfloat16
        except Exception:
            pass

    config = TadaConfig.from_pretrained(str(model_path), local_files_only=True)
    config.tokenizer_name = str(tokenizer_path)
    model = TadaForCausalLM.from_pretrained(
        str(model_path), config=config, torch_dtype=dtype, local_files_only=True
    ).to(device)
    model.eval()
    return model


def load_encoder(codec_path: Path, device: str, language: str):
    install_dac_shim()
    from tada.modules.encoder import Encoder
    # Hume's multilingual API selects a language-specific aligner here.
    # The reference transcript and audio must be in this same language.
    if language == "en":
        encoder = Encoder.from_pretrained(str(codec_path), subfolder="encoder")
    else:
        encoder = Encoder.from_pretrained(
            str(codec_path), subfolder="encoder", language=language
        )
    encoder = encoder.to(device)
    encoder.eval()
    return encoder


def serialize_prompt(prompt) -> dict:
    encoded = {}
    for field_name in prompt.__dataclass_fields__:
        value = getattr(prompt, field_name)
        if isinstance(value, torch.Tensor):
            encoded[field_name] = value.detach().cpu()
        elif isinstance(value, (list, int, float, str, type(None))):
            encoded[field_name] = value
        else:
            encoded[field_name] = value
    return encoded


def prepare_voice(request: dict, profile: Path, codec_path: Path) -> dict:
    reference_audio = Path(request["reference_audio"]).resolve()
    reference_text = str(request.get("reference_text", "")).strip()
    language = normalize_language(str(request.get("reference_language", "en")))
    if not reference_text:
        raise ValueError("Informe a transcrição exata do áudio de referência.")
    if not reference_audio.is_file():
        raise FileNotFoundError(f"Áudio de referência não encontrado: {reference_audio}")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    stage("Carregando encoder TADA")
    encoder = load_encoder(codec_path, device, language)

    stage(f"Alinhando a transcrição de referência ({language})")
    audio_np, sample_rate = sf.read(str(reference_audio), dtype="float32")
    audio = torch.from_numpy(np.asarray(audio_np, dtype=np.float32)).float()
    if audio.ndim == 1:
        audio = audio.unsqueeze(0)
    else:
        audio = audio.T
    audio = audio.to(device)

    with torch.inference_mode():
        prompt = encoder(audio, text=[reference_text], sample_rate=int(sample_rate))

    profile.mkdir(parents=True, exist_ok=True)
    prompt_path = profile / f"tada_prompt_{language}.pt"
    torch.save(serialize_prompt(prompt), prompt_path)
    del encoder, prompt
    if device == "cuda":
        torch.cuda.empty_cache()

    return {"status": "completed", "prompt_path": str(prompt_path),
            "reference_language": language}


def restore_prompt(prompt_data: dict, model, device: str):
    from tada.modules.encoder import EncoderOutput
    restored = {}
    model_dtype = next(model.parameters()).dtype
    for key, value in prompt_data.items():
        if isinstance(value, torch.Tensor):
            if value.is_floating_point():
                restored[key] = value.to(device=device, dtype=model_dtype)
            else:
                restored[key] = value.to(device=device)
        else:
            restored[key] = value
    return EncoderOutput(**restored)


def synthesize(request: dict, profile: Path, model_path: Path,
               tokenizer_path: Path) -> dict:
    text = str(request.get("text", "")).strip()
    if not text:
        raise ValueError("O texto para síntese não pode estar vazio.")
    requested_language = str(request.get("language", "auto")).strip().lower()
    language = "auto" if requested_language in ("auto", "") else normalize_language(requested_language)
    reference_language = normalize_language(
        str(request.get("reference_language") or ("en" if language == "auto" else language))
    )
    prompt_path = profile / f"tada_prompt_{reference_language}.pt"
    if not prompt_path.is_file():
        raise FileNotFoundError(
            f"Perfil sem prompt TADA preparado para {reference_language}. "
            "Recrie o prompt a partir do áudio e da transcrição de referência."
        )

    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        ensure_cpu_memory()
    stage("Carregando TADA 3B Multilingual")
    model = load_model(model_path, tokenizer_path, device)

    stage("Restaurando o prompt vocal")
    prompt_data = torch.load(prompt_path, map_location="cpu", weights_only=False)
    prompt = restore_prompt(prompt_data, model, device)

    seed = request.get("seed")
    if seed is not None:
        torch.manual_seed(int(seed))
        if device == "cuda":
            torch.cuda.manual_seed_all(int(seed))

    # Voicebox's TADA backend passes language as metadata but the current
    # upstream model.generate API itself receives prompt + text only.
    stage("Gerando fala pelo idioma identificado no texto" if language == "auto" else f"Gerando fala ({language})")
    with torch.inference_mode():
        result = model.generate(prompt=prompt, text=text)

    if not result.audio or result.audio[0] is None:
        raise RuntimeError("TADA não retornou áudio.")
    audio = result.audio[0].detach().cpu().numpy().squeeze().astype(np.float32)
    if audio.size == 0 or not np.isfinite(audio).all():
        raise RuntimeError("TADA retornou áudio vazio ou inválido.")

    output_path = Path(request["output_path"]).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output_path), audio, 24000, subtype="PCM_16")

    del model, prompt, prompt_data
    if device == "cuda":
        torch.cuda.empty_cache()
    return {"status": "completed", "output_path": str(output_path),
            "sample_rate": 24000, "language": language,
            "reference_language": reference_language}


def main() -> None:
    model_path = Path(sys.argv[1]).resolve()
    codec_path = Path(sys.argv[2]).resolve()
    tokenizer_path = Path(sys.argv[3]).resolve()
    profile = Path(sys.argv[4]).resolve()
    request = json.loads(sys.stdin.readline())
    operation = request.get("operation")
    try:
        if operation == "prepare_voice":
            result = prepare_voice(request, profile, codec_path)
        elif operation == "synthesize":
            result = synthesize(request, profile, model_path, tokenizer_path)
        else:
            raise ValueError(f"Operação TADA desconhecida: {operation}")
        emit(result)
    except Exception as error:
        emit({"status": "error", "operation": operation,
              "error_type": type(error).__name__, "error": str(error),
              "traceback": traceback.format_exc()})
        raise


if __name__ == "__main__":
    main()
