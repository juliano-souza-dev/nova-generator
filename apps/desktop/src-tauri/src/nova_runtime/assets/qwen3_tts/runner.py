"""Persistent JSON-lines worker for the Nova Generator Qwen3-TTS CustomVoice CPU runtime."""
import contextlib
import json
import os
import sys
import traceback
from pathlib import Path

import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: runner.py <model-directory>", file=sys.stderr)
        return 2

    model_path = Path(sys.argv[1]).resolve()
    if not (model_path / "config.json").is_file():
        print(f"Qwen3-TTS model not found: {model_path}", file=sys.stderr)
        return 2

    cpu_count = os.cpu_count() or 4
    torch.set_num_threads(max(1, min(cpu_count, int(os.environ.get("SRM_TTS_THREADS", cpu_count)))))
    torch.set_num_interop_threads(1)

    # NOVA_TTS_DEVICE: auto (default) | cpu | cuda; NOVA_TTS_DTYPE: auto |
    # float32 | float16 | bfloat16. GPU only activates when the installed
    # PyTorch build ships CUDA; the CPU wheel reports cuda unavailable.
    forced = os.environ.get("NOVA_TTS_DEVICE", "auto").strip().lower()
    if forced == "cpu":
        device = "cpu"
    elif forced in ("cuda", "gpu") and not torch.cuda.is_available():
        print("nova_tts_device=cuda requested but unavailable; using cpu",
              file=sys.stderr, flush=True)
        device = "cpu"
    else:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype_name = os.environ.get("NOVA_TTS_DTYPE", "auto").strip().lower()
    dtypes = {"float32": torch.float32, "float16": torch.float16,
              "bfloat16": torch.bfloat16}
    if dtype_name in dtypes and device != "cpu":
        dtype = dtypes[dtype_name]
    elif device == "cuda":
        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    else:
        dtype = torch.float32
    print(f"nova_tts_device={device} nova_tts_dtype={str(dtype).removeprefix('torch.')}",
          file=sys.stderr, flush=True)

    with contextlib.redirect_stdout(sys.stderr):
        try:
            model = Qwen3TTSModel.from_pretrained(
                str(model_path),
                device_map={"": device},
                dtype=dtype,
                attn_implementation="sdpa",
            )
        except Exception:
            if device == "cpu":
                raise
            print("voice_loader=cuda_failed_cpu_fallback", file=sys.stderr, flush=True)
            model = Qwen3TTSModel.from_pretrained(
                str(model_path),
                device_map={"": "cpu"},
                dtype=torch.float32,
                attn_implementation="sdpa",
            )

    for raw in sys.stdin:
        if not raw.strip():
            continue
        request = {}
        try:
            request = json.loads(raw)
            if request.get("operation") == "shutdown":
                print(json.dumps({"id": request.get("id"), "status": "completed",
                                  "operation": "shutdown"}), flush=True)
                return 0
            text = str(request.get("text", "")).strip()
            output_value = str(request.get("output_path", "")).strip()
            if not text:
                raise ValueError("The text field cannot be empty.")
            if not output_value:
                raise ValueError("The output_path field is required.")

            language = str(request.get("language", "English"))
            speaker = str(request.get("speaker", "Aiden"))
            output_path = Path(output_value).resolve()
            output_path.parent.mkdir(parents=True, exist_ok=True)

            with contextlib.redirect_stdout(sys.stderr):
                waveforms, sample_rate = model.generate_custom_voice(
                    text=text,
                    language=language,
                    speaker=speaker,
                )
            sf.write(str(output_path), waveforms[0], sample_rate)
            response = {
                "id": request.get("id"),
                "status": "completed",
                "output_path": str(output_path),
                "sample_rate": int(sample_rate),
                "speaker": speaker,
                "language": language,
            }
        except Exception as error:
            response = {
                "id": request.get("id"),
                "status": "error",
                "error": str(error),
                "traceback": traceback.format_exc(),
            }
        print(json.dumps(response, ensure_ascii=False), flush=True)
        sys.stdout.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
