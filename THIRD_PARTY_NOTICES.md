# Third-party notices

The voice generation subsystem is being adapted from [Personal-voice](https://github.com/juliano-souza-dev/Personal-voice), which is distributed under the MIT License.

The applicable MIT license notice is preserved in `LICENSE-Personal-voice`.

## Optional voice engines (downloaded on demand, not bundled)

- **Kokoro-82M** model weights by hexgrad, Apache License 2.0; `kokoro-onnx`
  wrapper, MIT License. Model files are downloaded from the kokoro-onnx
  GitHub releases only when the user installs the engine.
- **Chatterbox Multilingual pt-BR** (`ResembleAI/Chatterbox-Multilingual-pt-br`)
  and the `chatterbox-tts` package by Resemble AI, MIT License. Weights are
  downloaded from Hugging Face only when the user installs the engine.

## Voice studio interface (layout adapted)

The Audio Studio interface layout and flows (sidebar navigation, floating
generation composer over the history, voice grid with inspector, model
catalog with opt-in downloads and generation settings) are adapted from
[Voicebox](https://github.com/jamiepine/voicebox) by Jamie Pine, distributed
under the MIT License. No Voicebox branding or assets are used; the visual
identity remains Nova Generator's.
