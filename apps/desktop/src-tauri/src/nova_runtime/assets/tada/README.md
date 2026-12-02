# TADA 3B Multilingual

Nova's TADA engine is an optional, local-only voice-cloning engine. Its inference flow is ported from the MIT-licensed Voicebox Hume backend; see the repository's `LICENSE-Personal-voice` notice and the source project at https://github.com/jamiepine/voicebox.

## Resources

The engine downloads these resources only after the user explicitly chooses **Baixar e instalar TADA** in Audio Studio:

- `HumeAI/tada-3b-ml` — TADA 3B model
- `HumeAI/tada-codec` — audio encoder and language aligners
- `unsloth/Llama-3.2-1B` — tokenizer used by the TADA aligner

All resources and the dedicated Python environment are stored under Nova's managed resource root:

- `runtimes/tada-3b-ml`
- `models/tada-3b-ml`
- `models/tada-codec`
- `models/tada-tokenizer`

The TADA installer uses its own CPU-only PyTorch environment and private Hugging Face/Pip caches. It does not modify Qwen's environment or delete shared caches. Interrupted model downloads can be resumed. Uninstalling TADA removes only these TADA-owned directories; voice profiles, reference recordings, generated audio, and projects are preserved.

## Languages

The reference recording and its transcript must use the same language. Nova passes the corresponding language to Hume's encoder so it loads the matching aligner. The UI code `zh` is normalized to Hume's `ch` code for Chinese; English uses the default English aligner.

TADA's current `model.generate` interface receives the prepared voice prompt and text. The spoken output language is therefore determined by the text, not by a separate language argument. Write the text in the language you want the model to speak.

## Hardware and licensing

Nova currently runs this engine on CPU with FP32 weights. A conservative preflight check requires at least 20 GB of available physical RAM before synthesis to avoid exhausting system memory. Installing the model does not guarantee that the current computer can run it.

The model weights are subject to the Llama 3.2 Community License. A Hugging Face login and acceptance of the model's terms may be required for download. Inference itself runs locally; Nova does not send reference recordings or synthesis text to a hosted TTS service.
