"""Local TADA 3B Multilingual worker.

The inference flow follows the MIT-licensed Voicebox Hume TADA backend,
adapted to Nova's one-request JSON worker contract. The model, codec and
tokenizer are supplied as local paths; this worker never downloads models.
"""
from __future__ import annotations

import contextlib
import json
import os
import sys
import traceback
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

MODEL_REPO = "HumeAI/tada-3b-ml"
CODEC_REPO = "HumeAI/tada-codec"
TOKENIZER_REPO = "unsloth/Llama-3.2-1B"
LANGUAGES = {"en", "ar", "ch", "de", "es", "fr", "it", "ja", "pl", "pt"}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def stage(name: str) -> None:
    print(f"[TADA] {name}", file=sys.stderr, flush=True)


def install_dac_shim() -> None:
    """Install Voicebox's lightweight DAC Snake1d compatibility shim."""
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


def normalize_language(value: str) -> str:
    aliases = {
        "english": "en", "arabic": "ar", "chinese": "ch", "german": "de",
        "spanish": "es", "french": "fr", "italian": "it", "japanese": "ja",
        "polish": "pl", "portuguese": "pt",
        "zh": "ch",
    }
    language = aliases.get(value.strip().lower(), value.strip().lower())
    if language not in LANGUAGES:
        raise ValueError(
            "TADA 3B aceita os idiomas: en, ar, zh, de, es, fr, it, ja, pl e pt."
        )
    return language


def load_encoder(codec_path: Path, language: str, device: str):
    from tada.modules.encoder import Encoder

    # Critical multilingual behavior: the aligner is language-specific.
    # A prompt encoded with the default English aligner is not interchangeable.
    encoder = Encoder.from_pretrained(
        str(codec_path), subfolder="encoder", language=language, local_files_only=True
    ).to(device)
    encoder.eval()
    return encoder


def prepare_voice(request: dict, profile: Path, codec_path: Path, language: str) -> dict:
    reference_audio = Path(request["reference_audio"]).resolve()
    reference_text = str(request.get("reference_text", "")).strip()
    if not reference_text:
        raise ValueError("Informe a transcrição exata do áudio de referência.")
    if not reference_audio.is_file():
        raise FileNotFoundError(f"Áudio de referência não encontrado: {reference_audio}")

    stage(f"Carregando alinhador do idioma de referência ({language})")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    encoder = load_encoder(codec_path, language, device)

    stage("Codificando áudio e alinhando a transcrição")
    audio_np, sample_rate = sf.read(str(reference_audio), dtype="float32")
    audio = torch.from_numpy(np.asarray(audio_np, dtype=np.float32))
    if audio.ndim == 1:
        audio = audio.unsqueeze(0)
    else:
        audio = audio.T
    audio = audio.to(device)

    with torch.inference_mode():
        prompt = encoder(audio, text=[reference_text], sample_rate=int(sample_rate))

    profile.mkdir(parents=True, exist_ok=True)
    prompt_path = profile / f"tada_prompt_{language}.pt"
    prompt.save(str(prompt_path))
    del encoder
    if device == "cuda":
        torch.cuda.empty_cache()

    return {
        "status": "completed",
        "profile_path": str(profile),
        "prompt_path": str(prompt_path),
        "reference_language": language,
    }


def load_model(model_path: Path, tokenizer_path: Path, device: str):
    install_dac_shim()
    from tada.modules.aligner import AlignerConfig
    from tada.modules.tada import TadaConfig, TadaForCausalLM

    # Voicebox uses an ungated tokenizer mirror because TADA's default
    # tokenizer points to gated Meta weights. Keep this patch scoped to TADA.
    AlignerConfig.tokenizer_name = str(tokenizer_path)
    dtype = torch.float32
    if device == "cuda" and torch.cuda.is_bf16_supported():
        dtype = torch.bfloat16

    config = TadaConfig.from_pretrained(str(model_path), local_files_only=True)
    config.tokenizer_name = str(tokenizer_path)
    model = TadaForCausalLM.from_pretrained(
        str(model_path), config=config, torch_dtype=dtype, local_files_only=True
    ).to(device)
    model.eval()
    return model


def synthesize(request: dict, profile: Path, model_path: Path,
               codec_path: Path, tokenizer_path: Path) -> dict:
    text = str(request.get("text", "")).strip()
    if not text:
        raise ValueError("O texto para síntese não pode estar vazio.")
    language = normalize_language(str(request.get("language", "en")))
    prompt_language = normalize_language(
        str(request.get("reference_language") or language)
    )
    prompt_path = profile / f"tada_prompt_{prompt_language}.pt"
    if not prompt_path.is_file():
        raise FileNotFoundError(
            "Este perfil ainda não possui alinhamento para o idioma da referência "
            f"({prompt_language}). Reprepare a voz com o áudio e a transcrição nesse idioma."
        )

    device = "cuda" if torch.cuda.is_available() else "cpu"
    stage("Carregando o prompt vocal preparado")
    from tada.modules.encoder import EncoderOutput
    prompt = EncoderOutput.load(str(prompt_path), device=device)

    stage("Carregando TADA 3B Multilingual")
    model = load_model(model_path, tokenizer_path, device)

    seed = request.get("seed")
    if seed is not None:
        torch.manual_seed(int(seed))
        if device == "cuda":
            torch.cuda.manual_seed_all(int(seed))

    stage(f"Gerando fala em {language}")
    with torch.inference_mode():
        result = model.generate(prompt=prompt, text=text)

    if not result.audio or result.audio[0] is None:
        raise RuntimeError("TADA não retornou áudio.")
    audio = result.audio[0].detach().float().cpu().numpy().squeeze().astype(np.float32)
    if audio.size == 0 or not np.isfinite(audio).all():
        raise RuntimeError("TADA retornou áudio vazio ou inválido.")

    output_path = Path(request["output_path"]).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output_path), audio, 24000, subtype="PCM_16")

    del model, prompt
    if device == "cuda":
        torch.cuda.empty_cache()
    return {
        "status": "completed",
        "output_path": str(output_path),
        "sample_rate": 24000,
        "language": language,
        "reference_language": prompt_language,
    }


def main() -> None:
    model_path = Path(sys.argv[1]).resolve()
    codec_path = Path(sys.argv[2]).resolve()
    tokenizer_path = Path(sys.argv[3]).resolve()
    profile = Path(sys.argv[4]).resolve()
    request = json.loads(sys.stdin.readline())
    operation = request.get("operation")
    try:
        if operation == "prepare_voice":
            result = prepare_voice(
                request, profile, codec_path,
                normalize_language(str(request.get("reference_language", "en"))),
            )
        elif operation == "synthesize":
            result = synthesize(
                request, profile, model_path, codec_path, tokenizer_path
            )
        else:
            raise ValueError(f"Operação TADA desconhecida: {operation}")
        emit(result)
    except Exception as error:
        emit({
            "status": "error",
            "operation": operation,
            "stage": "worker",
            "error_type": type(error).__name__,
            "error": str(error),
            "traceback": traceback.format_exc(),
        })
        raise


if __name__ == "__main__":
    main()
