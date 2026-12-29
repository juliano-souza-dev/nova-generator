# TAREFA — Spike 0.5: render híbrido 3D+2D no PC do Juliano

**Divisão decidida pelo Juliano (2026-12-29):** “ele programa vc revis\ com
claude” · “cordene ele”. Ou seja: **você (Antigravity) programa** no PC do
Juliano; **Jokeborg coordena** (passa a tarefa, acompanha, cobra
relatório/números); **Jokeborg + Claude revisam** resultado, código e
números; **Juliano decide** o gate. Não aprove o próprio trabalho: entregue
números e artefatos para revisão.

Referência: `docs/estudio-novo/ESPECIFICACAO-v2.md` no repo
`juliano-souza-dev/nova-generator` (seções 3, 10 e 11). Se a cópia local do
repo estiver atrás da main, faça pull antes — a v2 é a referência, não a v1.

## Objetivo

Provar ou refutar, **no hardware real do Juliano** (i5-3470, 15,9 GB,
Intel HD, 1366×768), que o desenho de render da v2 sustenta a Fase A:
cena híbrida 3D+2D determinística renderizada offscreen e encodada
localmente em tempo e memória aceitáveis.

## O que construir (spike descartável, não é o estúdio)

Uma cena híbrida real, 30s, 1080×1920, 30fps (900 frames):

1. **3D**: pelo menos 1 modelo GLB do muse-kit
   (`C:\Users\jsouz\OneDrive\Desktop\gravitu\muse-kit`, CC0 — declare qual
   modelo, escala usada e licença no relatório) renderizado com Three.js,
   com luz e chão/cenário simples. Sem ShadowMap pesado;
   `devicePixelRatio = 1`.
2. **2D**: personagem cutout e/ou HUD/tipografia em Canvas2D desenhados
   por cima do 3D (legenda grande legível, fora das faixas de UI do
   TikTok: topo ~250px e base ~400px livres de texto importante).
3. **Câmera em movimento** durante os 30s (dolly/orbit/tracking — câmera
   parada de frente reprova o spike).
4. **Determinismo**: cena é função pura do tempo — `__seek(t)` (ou
   `__seek(frame)`); sem `Math.random`/`Date.now`/timers dentro da cena;
   aleatoriedade só com PRNG semeado. Mesmo `t` = mesmo frame.
5. **Composição no mesmo tick**: `renderer.render()` com
   `preserveDrawingBuffer: true` (ou blit imediato) →
   `ctx2d.drawImage(webglCanvas, 0, 0)` → 2D por cima → um único frame
   RGBA. Frame preto em qualquer trecho = falha registrada.
6. **Canal binário de frames**: nada de `invoke()` do Tauri serializando
   frame (8,29 MB/frame). Envie os frames por HTTP/WebSocket binário em
   127.0.0.1 para um processo local que faz stream no stdin do FFmpeg
   (`-f rawvideo`, `libx264 veryfast`) **com backpressure** — render
   espera o encoder, sem fila sem teto. Se o WebView2/Chrome local
   suportar WebCodecs `VideoEncoder`, pode testar como alternativa e
   comparar; declare qual rota gerou o MP4 entregue.
7. **Áudio**: pipeline próprio — pré-mix simples em WAV (tom/trilha de
   teste gerada localmente serve; nada de asset com licença incerta) e
   mux no MP4 final. Declare loudness medido.

Onde: pasta nova e isolada no PC (sugestão:
`C:\Users\jsouz\projects\estudio-novo-spike-0.5\`), sem tocar no Nova
instalado nem nos projetos dele. Sem instalar nada pesado, sem pagar
nada, sem conta nova. Use o que já existe no PC (ffmpeg/node/rust/python
no PATH; Three.js local se já houver cópia — se precisar baixar algo,
pare e reporte o quê e o tamanho antes).

## Medições obrigatórias (números reais, não estimativa)

- Tempo total de render dos 900 frames (relógio de parede, do primeiro
  frame ao MP4 fechado) e tempo médio por frame; se medir por etapa
  (seek/render/composição/transporte/encode), melhor.
- RAM pico do processo/conjunto durante o render (declare como mediu).
- **Hash de frames em 2 execuções**: rode o render (ou pelo menos
  frames amostrados: 0, 150, 450, 899) duas vezes e compare hash
  (SHA-256) frame a frame — idêntico ou declare a diferença/tolerância.
- `ffprobe` do MP4 final: resolução, fps, duração, codec, nº de frames,
  faixa de áudio.
- Especificação da máquina como detectada (CPU, RAM, GPU, resolução).
- Qualquer falha, frame preto, travamento ou desvio do desenho acima —
  declarado, não escondido. Número não medido = “não confirmado”.

## Artefatos exigidos

1. `RELATORIO-SPIKE-0.5.md` — medições acima, rota de transporte usada,
   modelo GLB e licença, como reproduzir (comandos exatos), falhas e
   limites honestos, e seu veredito go/no-go para a Fase A **com o porquê
   ancorado nos números** (o veredito final é do Juliano após revisão
   Jokeborg+Claude).
2. MP4 de prova (30s, 1080×1920, 30fps).
3. Contact sheet sequencial (pelo menos 8 frames ao longo dos 30s)
   mostrando câmera se movendo, GLB, personagem/HUD 2D e legenda.
4. Código do spike na pasta isolada, legível para revisão (Jokeborg e
   Claude vão ler). Nada de código gerado descartável sem comentário do
   que cada parte prova.

## Critérios de pronto (o Jokeborg confere um a um)

- [ ] MP4 existe, ffprobe = 1080×1920, 30fps, 30,0s, 900 frames, com áudio
- [ ] GLB do muse-kit visível + 2D Canvas2D por cima + câmera em movimento
      (contact sheet prova)
- [ ] Nenhum frame preto; legenda fora das faixas de UI
- [ ] Hash idêntico entre 2 execuções nos frames amostrados (ou
      diferença declarada e explicada)
- [ ] Tempo total, tempo/frame e RAM pico medidos e no relatório
- [ ] Canal binário com backpressure usado (ou WebCodecs declarado e
      comparado); nenhum frame via `invoke()` serializado
- [ ] Relatório completo com reprodução, falhas e veredito ancorado
- [ ] Nada pesado instalado, nada pago, Nova e projetos do Juliano intactos

## Como entregar

Deixe os artefatos na pasta do spike e responda nesta conversa com: caminho
da pasta, os números principais (tempo total, tempo/frame, RAM pico, hash
bateu ou não), rota de transporte e seu veredito. O Jokeborg cobra o que
faltar, revisa com o Claude e leva o veredito ao Juliano. Se travar em
algo (permissão, ferramenta faltando, WebView2 sem suporte), pare e
reporte o bloqueio exato em vez de contornar em silêncio.
