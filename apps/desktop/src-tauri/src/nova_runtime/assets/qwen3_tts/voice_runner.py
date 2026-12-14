"""Persistent JSON-lines worker for Qwen3-TTS using Voicebox synthesis semantics."""
import contextlib
import json
import os
import sys
import traceback
from pathlib import Path

import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from text_normalization import normalize_text
except ImportError:  # Older installed runtimes may not have the shared module yet.
    def normalize_text(text, language, dictionary_path=None):
        return text


def select_device_dtype():
    """Pick (device, dtype) honoring NOVA_TTS_DEVICE / NOVA_TTS_DTYPE.

    NOVA_TTS_DEVICE: auto (default) | cpu | cuda. Forcing cpu always wins,
    even on machines with a GPU. NOVA_TTS_DTYPE: auto (default) | float32 |
    float16 | bfloat16. Auto means bfloat16 on CUDA when supported (else
    float16) and float32 on CPU (float16 CPU inference is slow/unsupported
    for this model). Note: GPU only activates when the installed PyTorch
    build actually ships CUDA; the CPU wheel reports cuda unavailable.
    """
    forced = os.environ.get("NOVA_TTS_DEVICE", "auto").strip().lower()
    if forced in ("cpu",):
        device = "cpu"
    elif forced in ("cuda", "gpu"):
        device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cpu":
            print("nova_tts_device=cuda requested but unavailable; using cpu",
                  file=sys.stderr, flush=True)
    else:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype_name = os.environ.get("NOVA_TTS_DTYPE", "auto").strip().lower()
    dtypes = {"float32": torch.float32, "float16": torch.float16,
              "bfloat16": torch.bfloat16}
    if dtype_name in dtypes:
        dtype = dtypes[dtype_name]
        if device == "cpu" and dtype != torch.float32:
            print(f"nova_tts_dtype={dtype_name} ignored on cpu; using float32",
                  file=sys.stderr, flush=True)
            dtype = torch.float32
    elif device == "cuda":
        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    else:
        dtype = torch.float32
    return device, dtype


# Voice-clone prompts are small but torch.load + device transfer ran on
# every synthesis; cache by (path, mtime, device) for the worker lifetime.
_PROMPT_CACHE = {}


def _move_tensors_to_device(obj, device):
    """Best-effort recursive tensor transfer for prompt structures."""
    if torch.is_tensor(obj):
        return obj.to(device)
    if isinstance(obj, dict):
        return {key: _move_tensors_to_device(value, device) for key, value in obj.items()}
    if isinstance(obj, (list, tuple)):
        moved = [_move_tensors_to_device(value, device) for value in obj]
        return type(obj)(moved) if isinstance(obj, tuple) else moved
    if hasattr(obj, "__dict__"):
        for key, value in list(vars(obj).items()):
            try:
                setattr(obj, key, _move_tensors_to_device(value, device))
            except Exception:
                pass
    return obj


def load_voice_prompt(prompt_path: Path, device: str):
    stat = prompt_path.stat()
    key = (str(prompt_path), stat.st_mtime_ns, stat.st_size, device)
    cached = _PROMPT_CACHE.get(key)
    if cached is not None:
        return cached
    prompt = torch.load(prompt_path, map_location="cpu", weights_only=False)
    if device != "cpu":
        try:
            prompt = _move_tensors_to_device(prompt, device)
        except Exception as error:  # qwen_tts may move tensors itself
            print(f"nova_tts_prompt_device_move_failed={error}",
                  file=sys.stderr, flush=True)
    _PROMPT_CACHE.clear()
    _PROMPT_CACHE[key] = prompt
    return prompt


import logging
import re
from typing import List, Tuple

import numpy as np

# Chunking and crossfade behavior ported from Personal-voice/backend/utils/chunked_tts.py (MIT).
logger = logging.getLogger("nova.voicebox.qwen.chunked-tts")

# Default chunk size in characters.  Can be overridden per-request via
# the ``max_chunk_chars`` field on GenerationRequest.
DEFAULT_MAX_CHUNK_CHARS = 260
MAX_RUNAWAY_RETRIES = 2
MIN_RUNAWAY_RETRY_CHARS = 100

# Common abbreviations that should NOT be treated as sentence endings.
# Lowercase for case-insensitive matching.
_ABBREVIATIONS = frozenset(
    {
        "mr",
        "mrs",
        "ms",
        "dr",
        "prof",
        "sr",
        "jr",
        "st",
        "ave",
        "blvd",
        "inc",
        "ltd",
        "corp",
        "dept",
        "est",
        "approx",
        "vs",
        "etc",
        "e.g",
        "i.e",
        "a.m",
        "p.m",
        "u.s",
        "u.s.a",
        "u.k",
    }
)

# Paralinguistic tags used by Chatterbox Turbo.  The splitter must never
# cut inside one of these.
_PARA_TAG_RE = re.compile(r"\[[^\]]*\]")


def split_text_into_chunks(text: str, max_chars: int = DEFAULT_MAX_CHUNK_CHARS) -> List[str]:
    """Split *text* at natural boundaries into chunks of at most *max_chars*.

    Priority: sentence-end (``.!?`` not preceded by an abbreviation and not
    inside brackets) → clause boundary (``;:,—``) → whitespace → hard cut.

    Paralinguistic tags like ``[laugh]`` are treated as atomic and will not
    be split across chunks.
    """
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]

    chunks: List[str] = []
    remaining = text

    while remaining:
        remaining = remaining.lstrip()
        if not remaining:
            break
        if len(remaining) <= max_chars:
            chunks.append(remaining)
            break

        segment = remaining[:max_chars]

        # Try to split at the last real sentence ending
        split_pos = _find_last_sentence_end(segment)
        if split_pos == -1:
            split_pos = _find_last_clause_boundary(segment)
        if split_pos == -1:
            split_pos = segment.rfind(" ")
        if split_pos == -1:
            # Absolute fallback: hard cut but avoid splitting inside a tag
            split_pos = _safe_hard_cut(segment, max_chars)

        chunk = remaining[: split_pos + 1].strip()
        if chunk:
            chunks.append(chunk)
        remaining = remaining[split_pos + 1 :]

    return chunks


def _find_last_sentence_end(text: str) -> int:
    """Return the index of the last sentence-ending punctuation in *text*.

    Skips periods that follow common abbreviations (``Dr.``, ``Mr.``, etc.)
    and periods inside bracket tags (``[laugh]``).  Also handles CJK
    sentence-ending punctuation (``。！？``).
    """
    best = -1
    # ASCII sentence ends
    for m in re.finditer(r"[.!?](?:\s|$)", text):
        pos = m.start()
        char = text[pos]
        # Skip periods after abbreviations
        if char == ".":
            # Walk backwards to find the preceding word
            word_start = pos - 1
            while word_start >= 0 and text[word_start].isalpha():
                word_start -= 1
            word = text[word_start + 1 : pos].lower()
            if word in _ABBREVIATIONS:
                continue
            # Skip decimal numbers (digit immediately before the period)
            if word_start >= 0 and text[word_start].isdigit():
                continue
        # Skip if we're inside a bracket tag
        if _inside_bracket_tag(text, pos):
            continue
        best = pos
    # CJK sentence-ending punctuation
    for m in re.finditer(r"[\u3002\uff01\uff1f]", text):
        if m.start() > best:
            best = m.start()
    return best


def _find_last_clause_boundary(text: str) -> int:
    """Return the index of the last clause-boundary punctuation."""
    best = -1
    for m in re.finditer(r"[;:,\u2014](?:\s|$)", text):
        pos = m.start()
        # Skip if inside a bracket tag
        if _inside_bracket_tag(text, pos):
            continue
        best = pos
    return best


def _inside_bracket_tag(text: str, pos: int) -> bool:
    """Return True if *pos* falls inside a ``[...]`` tag."""
    for m in _PARA_TAG_RE.finditer(text):
        if m.start() < pos < m.end():
            return True
    return False


def _safe_hard_cut(segment: str, max_chars: int) -> int:
    """Find a hard-cut position that doesn't split a ``[tag]``."""
    cut = max_chars - 1
    # Check if the cut falls inside a bracket tag; if so, move before it
    for m in _PARA_TAG_RE.finditer(segment):
        if m.start() < cut < m.end():
            return m.start() - 1 if m.start() > 0 else cut
    return cut



def concatenate_audio_chunks(
    chunks: List[np.ndarray],
    sample_rate: int,
    crossfade_ms: int = 50,
) -> np.ndarray:
    """Concatenate audio arrays with a short crossfade to eliminate clicks.

    Each chunk is expected to be a 1-D float32 ndarray at *sample_rate* Hz.
    """
    if not chunks:
        return np.array([], dtype=np.float32)
    if len(chunks) == 1:
        return chunks[0]

    crossfade_samples = int(sample_rate * crossfade_ms / 1000)
    result = np.array(chunks[0], dtype=np.float32, copy=True)

    for chunk in chunks[1:]:
        if len(chunk) == 0:
            continue
        overlap = min(crossfade_samples, len(result), len(chunk))
        if overlap > 0:
            fade_out = np.linspace(1.0, 0.0, overlap, dtype=np.float32)
            fade_in = np.linspace(0.0, 1.0, overlap, dtype=np.float32)
            result[-overlap:] = result[-overlap:] * fade_out + chunk[:overlap] * fade_in
            result = np.concatenate([result, chunk[overlap:]])
        else:
            result = np.concatenate([result, chunk])

    return result

# Keep the existing worker call-site name while using Voicebox's exact audio concatenator.
concatenate_chunks = concatenate_audio_chunks


def apply_effects(waveform, sample_rate: int, effects_chain: list):
    enabled = [item for item in effects_chain if isinstance(item, dict) and item.get("enabled", True)]
    if not enabled:
        return waveform
    try:
        from pedalboard import (
            Pedalboard, Chorus, Reverb, Delay, Compressor, Gain,
            HighpassFilter, LowpassFilter, PitchShift,
        )
    except ImportError as error:
        raise RuntimeError(
            "Os efeitos de áudio ainda não estão instalados neste runtime. "
            "Atualize as dependências do Qwen3-TTS para habilitar o processamento."
        ) from error

    constructors = {
        "chorus": (Chorus, {
            "rate_hz": (1.0, 0.01, 20.0), "depth": (0.5, 0.0, 1.0),
            "feedback": (0.0, 0.0, 0.95), "centre_delay_ms": (7.0, 0.5, 50.0),
            "mix": (0.5, 0.0, 1.0),
        }),
        "reverb": (Reverb, {
            "room_size": (0.5, 0.0, 1.0), "damping": (0.5, 0.0, 1.0),
            "wet_level": (0.33, 0.0, 1.0), "dry_level": (0.4, 0.0, 1.0),
            "width": (1.0, 0.0, 1.0),
        }),
        "delay": (Delay, {
            "delay_seconds": (0.3, 0.01, 2.0), "feedback": (0.3, 0.0, 0.95),
            "mix": (0.3, 0.0, 1.0),
        }),
        "compressor": (Compressor, {
            "threshold_db": (-20.0, -60.0, 0.0), "ratio": (4.0, 1.0, 20.0),
            "attack_ms": (10.0, 0.1, 100.0), "release_ms": (100.0, 10.0, 1000.0),
        }),
        "gain": (Gain, {"gain_db": (0.0, -40.0, 40.0)}),
        "highpass": (HighpassFilter, {"cutoff_frequency_hz": (80.0, 20.0, 8000.0)}),
        "lowpass": (LowpassFilter, {"cutoff_frequency_hz": (8000.0, 200.0, 20000.0)}),
        "pitch_shift": (PitchShift, {"semitones": (0.0, -12.0, 12.0)}),
    }
    plugins = []
    for index, effect in enumerate(enabled):
        effect_type = effect.get("type")
        if effect_type not in constructors:
            raise ValueError(f"Efeito desconhecido na posição {index}: {effect_type}")
        constructor, definitions = constructors[effect_type]
        supplied = effect.get("params") or {}
        if not isinstance(supplied, dict):
            raise ValueError(f"Parâmetros inválidos para o efeito {effect_type}.")
        params = {}
        for name, (default, minimum, maximum) in definitions.items():
            value = supplied.get(name, default)
            if not isinstance(value, (int, float)) or not minimum <= float(value) <= maximum:
                raise ValueError(f"Parâmetro {name} inválido para o efeito {effect_type}.")
            params[name] = float(value)
        unknown = set(supplied) - set(definitions)
        if unknown:
            raise ValueError(f"Parâmetro não suportado em {effect_type}: {sorted(unknown)[0]}")
        plugins.append(constructor(**params))
    processed = Pedalboard(plugins)(waveform.astype("float32")[None, :], sample_rate)
    return processed[0]


def automatic_accent_instruction(language_name: str) -> str:
    """Voicebox-style pronunciation guidance without adding runtime dependencies."""
    accents = {
        "english": "Use a natural General American English accent.",
        "portuguese": "Use natural Brazilian Portuguese pronunciation, with correct word stress, closed ê/ô vowels and nasal ão/ém endings; never apply English pronunciation to Portuguese words.",
        "spanish": "Use clear, neutral Latin American Spanish pronunciation.",
        "french": "Use standard metropolitan French pronunciation.",
        "german": "Use standard German pronunciation from Germany.",
        "italian": "Use standard native Italian pronunciation.",
        "japanese": "Use standard contemporary Tokyo Japanese pronunciation.",
        "korean": "Use standard South Korean pronunciation.",
        "chinese": "Use standard Mandarin pronunciation (Mainland China).",
        "russian": "Use standard Russian pronunciation.",
    }
    if language_name == "auto":
        return (
            "Automatically follow the language spoken in the text. Use a natural General American accent "
            "for English and natural Brazilian Portuguese pronunciation for Portuguese. For other languages, "
            "use their standard native pronunciation. Adapt naturally when the text changes language; "
            "do not apply English pronunciation to Portuguese words or vice versa."
        )
    return accents.get(language_name, "Use natural native pronunciation for the selected language.")


def handle_request(model, profile_path: Path, request: dict, set_stage, device: str = "cpu") -> dict:
    # Persistent workers serve many voices: the profile travels with each
    # request; the argv profile is only a fallback for one-shot callers.
    if request.get("profile_path"):
        profile_path = Path(str(request["profile_path"])).resolve()
    operation = request.get("operation")
    if operation == "prepare_voice":
        set_stage("reference_audio_encoding")
        reference_audio = str(Path(request["reference_audio"]).resolve())
        reference_text = str(request["reference_text"])
        with contextlib.redirect_stdout(sys.stderr):
            full_prompt = model.create_voice_clone_prompt(
                ref_audio=reference_audio,
                ref_text=reference_text,
                x_vector_only_mode=False,
            )
        set_stage("reference_speaker_embedding")
        with contextlib.redirect_stdout(sys.stderr):
            speaker_only_prompt = model.create_voice_clone_prompt(
                ref_audio=reference_audio,
                ref_text=reference_text,
                x_vector_only_mode=True,
            )
        set_stage("voice_prompt_saving")
        torch.save(full_prompt, profile_path / "voice_clone_prompt.pt")
        torch.save(speaker_only_prompt, profile_path / "voice_clone_prompt_xvector.pt")
        (profile_path / "voice_clone_mode.txt").write_text("full_prompt", encoding="utf-8")
        (profile_path / "voice_clone_prompt_variants.txt").write_text("full_prompt,speaker_only", encoding="utf-8")
        return {
            "status": "completed",
            "profile_path": str(profile_path),
            "voice_clone_mode": "full_prompt",
            "available_prompt_variants": ["full_prompt", "speaker_only"],
        }

    if operation == "prepare_voice_design":
        instruct = str(request.get("instruct", "")).strip()
        if not 10 <= len(instruct) <= 800:
            raise ValueError("A descrição da voz precisa ter entre 10 e 800 caracteres.")
        set_stage("voice_design_profile_saving")
        (profile_path / "voice_design_instruct.txt").write_text(instruct, encoding="utf-8")
        return {"status": "completed", "profile_path": str(profile_path), "voice_mode": "voice_design"}

    if operation == "synthesize":
        voice_mode = str(request.get("voice_mode", "voice_clone"))
        # Always initialize the optional instruction: Base/voice_clone also reads it.
        instruct = str(request.get("instruct") or "").strip()
        if voice_mode == "voice_design":
            instruct = str(instruct or (profile_path / "voice_design_instruct.txt").read_text(encoding="utf-8")).strip()
            if not 10 <= len(instruct) <= 800:
                raise ValueError("A descrição da voz precisa ter entre 10 e 800 caracteres.")
        elif voice_mode != "voice_clone":
            raise ValueError("Modo de voz Qwen desconhecido.")
        prompt_variant = str(request.get("clone_conditioning") or "full_prompt").strip().lower()
        if prompt_variant not in ("full_prompt", "speaker_only"):
            raise ValueError("Variante de condicionamento vocal inválida.")
        prompt_path = profile_path / ("voice_clone_prompt_xvector.pt" if prompt_variant == "speaker_only" else "voice_clone_prompt.pt")
        set_stage("voice_prompt_loading")
        if voice_mode == "voice_clone" and not prompt_path.is_file():
            if prompt_variant == "speaker_only":
                raise ValueError("Este perfil ainda não possui o prompt Speaker-only. Recrie o perfil para gerar as duas variantes.")
            raise ValueError("O perfil de voz não contém o prompt Qwen.")
        prompt = load_voice_prompt(prompt_path, device) if voice_mode == "voice_clone" else None
        # Rebuild profiles created with speaker-only conditioning using the
        # full reference prompt, preserving the original reference WAV.
        mode_path = profile_path / "voice_clone_mode.txt"
        current_mode = mode_path.read_text(encoding="utf-8").strip() if mode_path.is_file() else ""
        if voice_mode == "voice_clone" and prompt_variant == "full_prompt" and current_mode != "full_prompt":
            reference_audio = request.get("reference_audio") or str(profile_path / "reference.wav")
            reference_text = str(request.get("reference_text") or "").strip()
            # Some existing app integrations send only the profile directory.
            # Keep an existing prompt usable when the integration does not
            # provide the reference audio and transcript needed to rebuild it.
            if Path(reference_audio).is_file() and reference_text:
                set_stage("reference_audio_encoding")
                with contextlib.redirect_stdout(sys.stderr):
                    prompt = model.create_voice_clone_prompt(
                        ref_audio=str(Path(reference_audio).resolve()),
                        ref_text=reference_text,
                        x_vector_only_mode=False,
                    )
                set_stage("voice_prompt_saving")
                torch.save(prompt, prompt_path)
                mode_path.write_text("full_prompt", encoding="utf-8")
        if voice_mode == "voice_clone" and (not isinstance(prompt, (list, tuple)) or not prompt):
            raise ValueError("O perfil de voz contém um prompt Qwen inválido ou vazio.")
        text = str(request["text"]).strip()
        if not text:
            raise ValueError("O texto para sintetização não pode estar vazio.")
        language_value = str(request.get("language", "English")).strip() or "English"
        language_aliases = {
            "chinese": "chinese", "english": "english", "japanese": "japanese",
            "korean": "korean", "german": "german", "french": "french",
            "russian": "russian", "portuguese": "portuguese", "spanish": "spanish",
            "italian": "italian", "auto": "auto",
        }
        language_key = language_value.lower()
        language_code_to_name = {
            "zh": "chinese", "en": "english", "ja": "japanese", "ko": "korean",
            "de": "german", "fr": "french", "ru": "russian", "pt": "portuguese",
            "es": "spanish", "it": "italian",
        }
        language_name = language_aliases.get(
            language_key, language_code_to_name.get(language_key, language_value.lower())
        )
        language_argument = "Auto" if language_name == "auto" else language_name.capitalize()
        seed_value = request.get("seed")
        seed = int(seed_value) if seed_value is not None else None
        set_stage("voice_generation")

        max_chunk_chars = int(request.get("max_chunk_chars", DEFAULT_MAX_CHUNK_CHARS))
        max_chunk_chars = min(2000, max(100, max_chunk_chars))
        crossfade_ms = int(request.get("crossfade_ms", 50))
        crossfade_ms = min(250, max(0, crossfade_ms))

        if request.get("normalize_text", True):
            text = normalize_text(text, language_name, request.get("pronunciation_dictionary"))
        chunks = [
            (chunk, language_name)
            for chunk in split_text_into_chunks(text, max_chunk_chars)
        ]
        if not chunks:
            raise ValueError("Não foi possível dividir o texto para síntese.")

        generated_chunks = []
        generated_sample_rate = None
        for chunk_index, (chunk_text, chunk_language) in enumerate(chunks):
            chunk_language_argument = "Auto" if chunk_language == "auto" else chunk_language.capitalize()
            chunk_seed = seed + chunk_index if seed is not None else None
            if chunk_seed is not None:
                torch.manual_seed(chunk_seed)
                if torch.cuda.is_available():
                    torch.cuda.manual_seed(chunk_seed)

            with contextlib.redirect_stdout(sys.stderr), torch.inference_mode():
                if voice_mode == "voice_design":
                    design_prompt = instruct
                    # In Auto mode, let Qwen infer pronunciation from the
                    # complete text. Only add accent guidance when the user
                    # explicitly supplied it; do not bias the native Auto test.
                    generation_instruct = str(request.get("style_instruct") or "").strip()
                    if not generation_instruct and request.get("accent_guidance", True):
                        generation_instruct = automatic_accent_instruction(chunk_language)
                    combined_instruct = (
                        f"{design_prompt.rstrip('. ')}. {generation_instruct}"
                        if generation_instruct else design_prompt
                    )
                    wavs, chunk_sample_rate = model.generate_voice_design(
                        text=chunk_text,
                        instruct=combined_instruct,
                        language=chunk_language_argument,
                    )
                else:
                    # Voicebox's Base backend forwards the optional instruct
                    # argument to generate_voice_clone. Preserve that contract
                    # and provide language-appropriate pronunciation guidance.
                    # Accent guidance for clones is opt-in via the UI toggle
                    # (default on): PT-BR/EN pronunciation improves for most
                    # references, and the A/B switch lets the user compare
                    # against pure reference conditioning per generation.
                    profile_instruct = str(instruct or "").strip()
                    style_instruct = str(request.get("style_instruct") or "").strip()
                    if not style_instruct and request.get("accent_guidance", True):
                        style_instruct = automatic_accent_instruction(chunk_language)
                    instructions = [value for value in (profile_instruct, style_instruct) if value]
                    generation_instruct = " ".join(instructions)
                    wavs, chunk_sample_rate = model.generate_voice_clone(
                        text=chunk_text,
                        voice_clone_prompt=prompt,
                        language=chunk_language_argument,
                        instruct=generation_instruct or None,
                    )

            if int(chunk_sample_rate) <= 0:
                raise RuntimeError("O motor TTS retornou uma taxa de amostragem inválida.")
            if generated_sample_rate is not None and int(chunk_sample_rate) != int(generated_sample_rate):
                raise RuntimeError("O motor TTS retornou taxas de amostragem diferentes entre trechos.")
            generated_sample_rate = int(chunk_sample_rate)
            generated_chunks.append(np.asarray(wavs[0], dtype=np.float32))
            set_stage(f"voice_generation_chunk_{chunk_index + 1}_of_{len(chunks)}")

        waveform = concatenate_audio_chunks(
            generated_chunks, generated_sample_rate, crossfade_ms=crossfade_ms
        )
        applied_effects = request.get("effects_chain") or []
        if not isinstance(applied_effects, list):
            raise ValueError("A cadeia de efeitos precisa ser uma lista.")
        if applied_effects:
            set_stage("audio_effects")
            waveform = apply_effects(waveform, int(chunk_sample_rate), applied_effects)
        # Voicebox leaves the model's native timing untouched. Do not apply
        # Nova-only time stretching or synthetic tail padding here.
        set_stage("audio_file_writing")
        output = Path(request["output_path"]).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(output), waveform, chunk_sample_rate)
        return {
            "status": "completed",
            "output_path": str(output),
            "sample_rate": int(chunk_sample_rate),
            "chunks": len(chunks),
            "effects_applied": len([item for item in applied_effects if isinstance(item, dict) and item.get("enabled", True)]),
            "language": language_name,
        }

    raise ValueError("Unsupported operation: " + str(operation))


def main() -> int:
    if len(sys.argv) != 3:
        print("Usage: voice_runner.py <model-directory> <profile-directory>", file=sys.stderr)
        return 2

    model_path = Path(sys.argv[1]).resolve()
    profile_path = Path(sys.argv[2]).resolve()
    stage = "runtime_initialization"
    try:
        cpu_count = os.cpu_count() or 4
        torch.set_num_threads(max(1, min(cpu_count, 8)))
        torch.set_num_interop_threads(1)
        stage = "model_loading"
        device, dtype = select_device_dtype()
        print(f"nova_tts_device={device} nova_tts_dtype={str(dtype).removeprefix('torch.')}",
              file=sys.stderr, flush=True)
        with contextlib.redirect_stdout(sys.stderr):
            try:
                model = Qwen3TTSModel.from_pretrained(
                    str(model_path), device_map=device, dtype=dtype,
                    low_cpu_mem_usage=True,
                )
                print("voice_loader=optimized", file=sys.stderr, flush=True)
            except Exception as optimized_error:
                print(f"voice_loader=legacy_fallback reason={type(optimized_error).__name__}: {optimized_error}", file=sys.stderr, flush=True)
                try:
                    model = Qwen3TTSModel.from_pretrained(
                        str(model_path), device_map={"": device}, dtype=dtype,
                        attn_implementation="sdpa",
                    )
                except Exception:
                    if device == "cpu":
                        raise
                    # A GPU load failure (VRAM, driver, dtype) must not brick
                    # synthesis: retry once on CPU FP32.
                    print("voice_loader=cuda_failed_cpu_fallback", file=sys.stderr, flush=True)
                    device, dtype = "cpu", torch.float32
                    model = Qwen3TTSModel.from_pretrained(
                        str(model_path), device_map={"": "cpu"}, dtype=torch.float32,
                        attn_implementation="sdpa",
                    )
    except Exception as error:
        print(json.dumps({
            "status": "error",
            "id": None,
            "operation": "startup",
            "stage": stage,
            "error_type": type(error).__name__,
            "error": str(error),
            "traceback": traceback.format_exc(),
        }, ensure_ascii=False), flush=True)
        return 1

    for line_number, raw in enumerate(sys.stdin, start=1):
        if not raw.strip():
            continue
        request = {}
        operation = "request_parsing"
        stage = "request_parsing"
        try:
            request = json.loads(raw)
            stage = "request_validation"
            if not isinstance(request, dict):
                raise TypeError("A solicitação recebida precisa ser um objeto JSON.")
            operation = str(request.get("operation") or "unknown")
            if operation == "shutdown":
                print(json.dumps({"status": "completed", "id": request.get("id"),
                                  "operation": "shutdown", "stage": "completed"},
                                 ensure_ascii=False), flush=True)
                return 0
            stage = "voice_prompt_loading" if operation == "synthesize" else "voice_prompt_preparation"
            def set_stage(value):
                nonlocal stage
                stage = value
            response = handle_request(model, profile_path, request, set_stage, device)
            response.update({
                "id": request.get("id"),
                "operation": operation,
                "stage": "completed",
            })
        except Exception as error:
            response = {
                "status": "error",
                "id": request.get("id") if isinstance(request, dict) else None,
                "operation": operation,
                "stage": stage,
                "line": line_number,
                "error_type": type(error).__name__,
                "error": str(error),
                "traceback": traceback.format_exc(),
            }
        print(json.dumps(response, ensure_ascii=False), flush=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
