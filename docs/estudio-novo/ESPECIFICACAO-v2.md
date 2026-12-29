# ESPECIFICAÇÃO v2 — Motor universal de animação com IA

Data: 2026-12-29 · Status: **especificação v2 — Juliano + Claude + Antigravity (rodada v1 incorporada). Nenhum código do estúdio novo ainda; Spike 0.5 é a próxima prova.**
Substitui a v1 (`ESPECIFICACAO-v1.md`) incorporando as revisões da rodada v1
(`revisoes-claude-antigravity.md`, seção “Rodada v1”) e a divisão de trabalho
decidida pelo Juliano abaixo. A correção de escopo da v1 segue valendo integralmente.

## Decisão de escopo do Juliano (2026-12-29)

> “eu n quero saber se é matematica, se é pórtugues se é o caralho de asas.
> O motor de animação deve ser capaz de gerar de um tudo. Cenas com 3D + 2D.
> A ferramenta recebe um video, analisa junto da IA (você) todo o processo
> que foi usado ali na composição daquela cena. Frame a FRAME entende de
> camera, de modelagem, de luz de absolutamente tudo. Uma skill para cada
> coisa, para animar, para como desenhar, aonde buscar. É um motor gigante”

Tradução para a especificação:

1. **Motor de animação universal**, não ferramenta de nicho educativo.
   Matemática, inglês, português, história, humor, publicidade, clipe,
   tutorial — são só **exemplos de uso**. Nenhum nicho guia a arquitetura,
   o modelo de dados ou o catálogo de skills.
2. **Capacidade central: aprendizado de cena.** A ferramenta recebe
   **qualquer vídeo** e, junto com a IA, analisa **frame a frame todo o
   processo de composição da cena** — câmera, modelagem 3D, desenho 2D,
   luz, materiais, personagens, rig, atuação, partículas, pós-produção,
   tipografia, áudio e ritmo — e **reconstrói esse processo como cena
   editável 3D+2D**, parametrizada e reexecutável.
3. **Uma skill especializada para cada domínio** (seção 6): decupagem,
   câmera, modelagem, luz, desenho/rig 2D, animação/acting,
   materiais/textura, partículas/efeitos, tipografia, áudio, busca de
   assets, QA, render. Catálogo **extensível**; o orquestrador compõe as
   skills que cada cena pede.
4. É um **motor gigante** por desenho: a v1 de implementação é enxuta
   (seção 10), mas nada nela pode fechar a porta para o motor completo.
5. **[JULIANO] Engenharia reversa é da casa, não comprada.** A skill
   `reverse-any-video` do HyperFrames é recurso **Pro** (assinatura +
   créditos, pessoas re-geradas via HeyGen, assets recortados do
   original, telemetria). Decisão dele em 2026-12-29: “então n vamos
   usar ela, vamos criar a nossa”. O motor usa a skill própria
   **`gravitu_reverse_scene`** — gratuita e local (ffmpeg,
   faster-whisper, Three.js, muse-kit CC0), peça central do
   aprendizado de cenas/clonagem: processo frame a frame por domínio
   → cena editável 3D+2D determinística `__seek(t)` com diff/QA
   contra a referência e conteúdo original. Nenhuma dependência de
   conta Pro/créditos entra na arquitetura.

## Divisão de trabalho e coordenação (decisão do Juliano, 2026-12-29)

> “ele programa vc revis\ com claude” · “cordene ele” [coordene ele]

- **Antigravity programa** no PC do Juliano (hardware real dele:
  i5-3470, 15,9 GB, Intel HD, 1366×768) — implementação, spike e
  medições acontecem lá, não na VM do Jokeborg.
- **Jokeborg coordena o Antigravity**: passa a tarefa com prompt claro,
  critérios de pronto e relatório exigido; acompanha; cobra
  relatório/números; confere o entregue contra os critérios.
- **Jokeborg + Claude revisam** resultado, código e números antes de
  qualquer veredito chegar ao Juliano como conclusão. Divergência entre
  revisão e implementação volta ao Antigravity como tarefa de correção,
  não vira conserto silencioso do Jokeborg.
- **Juliano decide** gates de produto e aprova cada etapa; nenhum dos
  três agentes aprova o próprio trabalho.
- Número medido na VM do Jokeborg é só referência declarada — nunca
  substitui medição no PC do Juliano como prova oficial.

Base de evidência (provado, não reinventado): diagnóstico Nova+Gravitu
2026-12-29; motor Gravitu determinístico `__seek(t)` com orquestrador,
gates e 9 skills da casa (incl. `gravitu_reverse_scene`, criada e
validada com `./gravitu doctor` em 2026-12-29); muse-kit com 36
modelos GLB CC0 catalogados;
Fase 1 Gravitu→Nova implementada e publicada (v0.4.31, preview vivo com
variáveis); vídeos provados em formatos distintos (quadro-gelo ANIM-23,
matemática visual, demo 3D+2D de 15s) — provas de capacidade do motor,
não definição do produto.

Como ler: **[JULIANO]** decisão de produto dele · **[CLAUDE]** revisão de
arquitetura · **[ANTIGRAVITY]** revisão de implementação no PC real ·
**❓** decisão aberta (reunidas na seção 12). Limites honestos na seção 11.

---

## 1. Visão e produto

Um estúdio desktop onde um criador solo e uma IA produzem **qualquer
animação** juntos: a IA analisa, propõe e constrói na frente dele; ele
aprova cada gate, ajusta com a mão no preview e decide o que sai.

O ciclo central do produto é **aprender → reconstruir → variar**:

1. **Aprender** — um vídeo de referência (ou uma ideia, ou um roteiro)
   entra; o motor decupa frame a frame e extrai o **processo** de
   composição: o que a câmera faz, como a cena é modelada/desenhada,
   como a luz se comporta, como cada elemento entra, se move e sai, em
   que ritmo, com que tipografia e que som.
2. **Reconstruir** — esse processo vira uma **cena editável 3D+2D** no
   motor: storyboard, elementos com transform puro em `t`, variáveis,
   keyframes, rigs, luzes e câmera — tudo dado, tudo reexecutável e
   determinístico por máquina/build.
3. **Variar** — com o processo na mão, o criador gera o vídeo dele:
   outro tema, outro texto, outros personagens, outra duração — mesmo
   domínio de técnica, conteúdo original. Ajuste fino manual no preview
   inteligente; Modo IA edita por patches ao vivo.

Casos de uso são ilimitados por desenho. Exemplos que já provamos e que
continuam valendo como testes do motor: aula curta de qualquer matéria,
série de palavra em contextos, matemática visual, história animada com
personagem 2D sobre cenário 3D, motion graphics tipográfico, recriação
original de formato viral. Nenhum deles é “o produto”.

Fora de escopo: editor de timeline genérico tipo Premiere (o Nova segue
existindo para isso), fotorealismo cinematográfico como padrão,
publicação automática sem aval, colaboração multiusuário simultânea.

**[JULIANO]** ❓ Nome do estúdio/motor e se nasce produto vendável ou
ferramenta pessoal primeiro. Adiado sem bloquear a Fase 0.5/A (Claude).

## 2. Princípios inegociáveis

1. **Universalidade**: nenhum domínio de conteúdo é especial no motor.
   Nicho entra como template/skill de conteúdo, nunca como arquitetura.
2. **Processo, não arquivo**: o que o motor guarda é o processo de
   composição (cena como dado editável), não um MP4 morto.
3. **Determinismo por máquina e build**: cena é função pura do tempo;
   mesmo frame `t` = mesmo resultado na mesma máquina/build/driver, com
   hash de frames de referência e tolerância explícita em teste. Sem
   `Math.random`, relógio ou timer dentro da cena; aleatoriedade só com
   PRNG semeado.
4. **Originalidade**: aprende-se processo, técnica, ritmo e estrutura.
   Personagem, texto, voz, música, logo e marca do vídeo de referência
   não são copiados; a reconstrução é conteúdo original. Assets com
   licença registrada (seção 6.11 e 9).
5. **Gates humanos**: decupagem aprovada antes de reconstruir; roteiro
   completo aprovado antes de voz/código; QA e gate de qualidade
   aprovados antes de export; aval por vídeo antes de postar. Skill
   nunca aprova o próprio trabalho — gate é do orquestrador + humano.
6. **Ajuste manual é lei**: propriedade ajustada à mão ganha `locked`;
   IA propõe patches, nunca sobrescreve ajuste manual travado.
7. **Um único escritor**: só o orquestrador escreve no projeto; agentes
   e skills propõem patches tipados que ele valida e aplica ou rejeita.
8. **Skills como cidadãos de primeira classe**: catálogo versionado,
   contrato de runtime (seção 7), log ao vivo, artefatos clicáveis,
   custo visível antes de rodar.
9. **Produção visível**: nada escondido, terminal nunca pisca; cada
   etapa mostra o que faz, quanto tempo e quanto custa.
10. **Honestidade de limite**: o não provado é “não confirmado” — em
    decupagem, métrica, licença ou capacidade. Nunca inventar timestamp,
    cor, posição ou capacidade.

## 3. Arquitetura

**[CLAUDE + ANTIGRAVITY]** revisado; decisões fechadas marcadas.

- **Desktop Tauri 2 + React + Rust** — confirmado pelos dois revisores.
  Janela inicial 1280×720 ou maximizada em tela ≤800px de altura
  (1366×768 do Juliano), painéis colapsáveis, preview confortável.
  “Do zero” significa produto e arquitetura novos; reaproveita-se
  aprendizado e peças provadas (motor Gravitu, processo de
  instalador/updater), declarando a origem de cada peça — sem herdar os
  bugs conhecidos do Nova (barra do `add_text`, export só em foreground,
  `latest.json` 403: manifesto público na URL exata do updater desde a
  v0.1.0).
- **Interface estável × catálogo que cresce [CLAUDE]**: interface
  estável (muda com versionamento e migração, nunca por domínio novo)
  = contrato de skill (seção 7), modelo de dados/Scene Graph (seção 8),
  `getTransform`, formato de patches e critérios de gate. Conteúdo que
  cresce sem tocar o núcleo = catálogo de skills de domínio (seção 6),
  templates/processos e tipos de nó registrados. “Motor universal” é
  visão e critério de desenho, não requisito de abstração antecipada:
  domínio novo entra como skill/nó/template, nunca como cirurgia no
  núcleo.
- **Scene Graph JSON declarativo, nós fechados e versionados
  [ANTIGRAVITY]**: a cena é dado JSON referenciando um catálogo fechado
  de tipos de nó do motor — `CameraRig`, `Stage3D`, `MeshGLB`,
  `LightRig`, `CutoutRig2D`, `Sprite2D`, `VectorShape`,
  `ParticleEmitter`, `Typography`, `AudioTrack`, `PostFX`. Skill nunca
  gera JS solto por vídeo; skill emite e patcha Scene Graph. JS/TS novo
  só entra como **novo tipo de nó registrado** no motor (versionado,
  testado, com schema), nunca como script descartável de projeto. Sem
  `eval` de código gerado. `getTransform` e `locked` são garantidos por
  schema, não por linter sobre código livre.
- **Motor de cena unificado** em JS/TS no WebView: Canvas2D + Three.js
  sobre **uma única fonte de verdade** (Scene Graph + storyboard +
  variáveis + keyframes). Estado (valores base, keyframes, locks,
  versão) é separado de avaliação: `getTransform(elementId, frame,
  stateVersion)` é função pura sobre um estado versionado; todo render
  registra a `stateVersion` usada, para hash de frames ser reproduzível
  depois. GSAP/DOM/Web Animations não são fontes de estado da cena.
- **Render offscreen, sem captura de janela** — decisão dos dois
  revisores: canvas interno na resolução do projeto (ex.: 1080×1920),
  loop determinístico `__seek(frame)`; zero PNG temporário. Preview na
  UI é o mesmo canvas escalado por CSS. Chromium headless via CDP só
  como plano B sob demanda para cena HTML/CSS complexa, baixado fora do
  instalador. Encoder `libx264 veryfast` padrão; QSV só após validar na
  máquina.
- **Canal binário de frames [ANTIGRAVITY]**: frame RGBA 1080×1920 =
  8,29 MB; 60s@30fps ≈ 14,9 GB de tráfego. Isso **nunca** passa pelo
  `invoke()` padrão do Tauri (IPC serializado mata o i5). Canal binário
  dedicado: WebView envia cada frame via HTTP/WebSocket binário em
  127.0.0.1 para listener em Rust, que faz stream no stdin do FFmpeg
  (`-f rawvideo`) com **backpressure** (render espera o encoder, nunca
  acumula fila sem teto). WebCodecs `VideoEncoder` é alternativa a
  testar no Spike 0.5 se o WebView2 local suportar.
- **Composição 3D+2D explícita no mesmo tick [ANTIGRAVITY]**:
  Three.js (WebGL) e Canvas2D são canvases separados; o frame final é
  composto no mesmo tick — `renderer.render()` com
  `preserveDrawingBuffer: true` (ou blit imediato) →
  `ctx2d.drawImage(webglCanvas, 0, 0)` → personagem/HUD/tipografia
  Canvas2D por cima → um único frame RGBA sai pelo canal binário. Sem
  isso o WebGL devolve frame preto; o Spike 0.5 prova essa composição.
- **Áudio com pipeline próprio [ANTIGRAVITY]**: stdin rawvideo só leva
  vídeo. Narração/trilha/SFX com ducking são pré-mixados em WAV pelo
  FFmpeg a partir das faixas e offsets em frames da timeline
  (`AudioTrack`), muxados no mesmo comando ou em passo final
  `-c:v copy`. Loudness medido no arquivo final.
- **Spike antes de construir (Fase 0.5)**: benchmark de render
  **híbrido real** no PC do Juliano, programado pelo Antigravity sob
  coordenação do Jokeborg e revisado por Jokeborg+Claude: 1 GLB
  Three.js (muse-kit) + personagem/HUD Canvas2D + câmera em movimento,
  1080×1920@30fps por 30s, `__seek(t)` determinístico, render offscreen
  pelo canal binário → FFmpeg. Mede tempo total, tempo/frame, RAM pico,
  hash de frames em 2 execuções e ffprobe. Canvas2D simples não vale
  como spike. Se o spike falhar, a arquitetura muda — por isso ele vem
  primeiro e a Fase A não começa sem os números.
- **Orçamento 3D na máquina real**: 1–2 GLBs ativos por cena,
  `devicePixelRatio = 1` no scrub, sem ShadowMap pesado, bake de 3D
  estático para sprite quando ajudar. Loader GLB próprio sem
  Draco/KTX2/morph (limite declarado); só 3 dos 36 modelos do muse-kit
  têm animação embutida — medir uso real antes de investir mais no
  loader.
- **Runtime de skills/agentes**: orquestrador compõe skills por cena;
  cada run é processo filho controlado pelo Rust com contrato da
  seção 7. Agentes (Jokeborg, Claude, Antigravity ou outros) são
  **executores** conectados por esse contrato — quem desenvolve o
  produto é processo de trabalho, não arquitetura; o estúdio não
  depende de nenhum agente nomeado.
- **Ferramentas externas atrás de adaptador**: FFmpeg/ffprobe, Whisper,
  Blender, HyperFrames, Chromium headless entram como adaptadores com
  interface própria e pacote sob demanda fora do instalador base
  (download só com ação explícita e aviso de custo/tamanho). No PC hoje:
  ffmpeg 9.1, ffprobe, node, rustc/cargo e python no PATH; blender,
  whisper e playwright fora do PATH.
- **Persistência híbrida com fonte de verdade por dado [CLAUDE]**:
  pasta do projeto em JSON/MD + SQLite (`studio.db`) desde o dia 1
  (Antigravity), com dono único por dado para os dois nunca divergirem:
  **cena/Scene Graph, storyboard, variáveis, keyframes, locks,
  PROCESS_LOCK, roteiro e breakdown moram só no JSON** da pasta;
  **fila, histórico de runs/custo, publicações, métricas e cache de
  decupagem moram só no SQLite**. O índice SQLite é reconstruível a
  partir da pasta (reindexação completa é operação suportada e testada);
  dado que só existe no SQLite é declarado como tal na UI (backup da
  pasta não o carrega).
- **Único escritor enforçado [CLAUDE]**: só o orquestrador escreve no
  projeto, com lock de sessão e detecção de edição externa (hash/mtime
  dos JSONs conferidos antes de cada escrita). Se o JSON mudar no disco
  durante sessão aberta, o estúdio **para e pede decisão** —
  recarregar descartando o estado da sessão, mesclar por patch com
  `base_version`, ou salvar cópia de conflito. Nunca sobrescrever
  edição externa silenciosamente.
- **Fila de projetos**: fila única ordenável; teto de ativos é regra de
  produto a confirmar **[JULIANO]** ❓ (cap de 5 é herança do Nova, sem
  justificativa técnica — Claude). Download/corte avulso não ocupa vaga.
- **Formatos de projeto**: 9:16, 16:9 e 1:1 como propriedade do
  projeto (resolução + FPS), não do motor.

❓ **[CLAUDE]** Onde agentes rodam (local chamando APIs, ponte, híbrido)
e metas de latência do Modo IA: preview atualiza <300 ms após patch
aprovado; resposta de agente em segundos é aceitável se a edição for
assíncrona com preview ao vivo. “Tempo real” sem meta vira nome
enganoso — definir números na Fase C.

## 4. Aprendizado de cena — o coração do motor

Recebe **qualquer vídeo** (arquivo arrastado ou link) e extrai o
processo de composição completo, frame a frame, junto com a IA.
Quem executa é a skill da casa **`gravitu_reverse_scene`** (gratuita/
local, no lugar da `reverse-any-video` Pro — decisão no topo),
compondo as skills de domínio da seção 6 pelo orquestrador e
entregando `REVERSE.md` com processo, reconstrução, licenças e
incertezas:

1. **Ingestão local (custo zero de token)**: ffprobe (resolução, FPS,
   duração, faixas), contact sheets, janelas em FPS nativo ao redor de
   transições e entradas de texto, forma de onda e loudness do áudio.
   **Filtro local antes da visão [ANTIGRAVITY]**: detector de cortes e
   keyframes visuais 100% local (ffmpeg `select='gt(scene,...)'` +
   diff de histograma/SSIM) roda primeiro; a IA de visão só recebe
   (a) contact sheet global, (b) frames exatos antes/depois de cada
   corte detectado e (c) janelas curtas onde houve movimento relevante.
   **Cache por hash** do vídeo + parâmetros no `studio.db`: reabrir ou
   ajustar o processo nunca re-decupa o mesmo vídeo do zero.
2. **Decupagem com IA**: beats com tempo exato em frames, sem lacunas
   do início ao fim; cortes distinguidos (seco, jump cut, punch-in,
   flash de 1–3 frames, wipe, transição de luz); **camadas por cena**:
   câmera/enquadramento · cenário/modelagem · luz/materiais ·
   personagens/ação · desenho 2D/overlays/tipografia · partículas/pós ·
   áudio/ritmo. Posições normalizadas, escala, pose, expressão, olhar,
   props, caixa/fonte/cor/contorno de legenda, frames exatos de
   entrada/mudança/saída. Incerteza marcada “não confirmado” — nunca
   inventar timestamp, hex, posição ou easing.
3. **Artefatos do aprendizado**: `BREAKDOWN.md` (ficha técnica, tabela
   beat a beat, style guide, mapa de camadas), `storyboard` pronto para
   o motor, e o **processo reconstruível**: quais skills, em que ordem,
   com que parâmetros, produzem aquela cena.
4. **Gate 1**: o criador aprova a decupagem antes de qualquer
   reconstrução. **Orçamento de quadros com número [CLAUDE]**: teto
   padrão de quadros enviados à visão por vídeo e FPS de amostragem são
   definidos no projeto, mostrados antes de rodar com custo estimado;
   ao atingir o teto, o resultado é **análise parcial declarada**
   (trechos não analisados marcados no breakdown), nunca parcial
   silenciosa. Vídeo longo é analisado por trecho, com teto por trecho.
5. **Reconstrução original**: com o processo aprovado, o orquestrador
   compõe as skills de domínio (seção 6) para reconstruir a cena como
   dado editável 3D+2D — personagens, textos e marcas novos; técnica,
   ritmo e estrutura aprendidos.

O aprendizado alimenta a **biblioteca de processos/formatos**: cada cena
aprendida ou criada vira item reutilizável com **PROCESS_LOCK modular
[ANTIGRAVITY]** (substitui o MODEL_LOCK centrado em personagem):
`camera_grammar`, `lighting_palette`, `typography_hud`,
`character_rig` (**opcional** — cena universal pode não ter
personagem), `audio_mix_profile`; módulos independentes, cada um com
regras (safe zone, paleta, proibições) e exemplos aprovados. Novo vídeo
reusa os módulos que o processo pede; deriva é auditada no
primeiro/meio/último frame de cada cena.

**Aprendizado de cena é problema de pesquisa medido, não promessa
[CLAUDE]**:
- **Métrica de fidelidade**: diferença perceptual média entre frames
  reconstruídos e frames da referência, por beat, com limiar de
  aceitação declarado por classe de cena; acompanhada de conferência
  estrutural (nº de beats/cortes, tempos de entrada, posição/escala dos
  elementos principais dentro de tolerância). Fidelidade mede processo
  reconstruído com conteúdo original — não é cópia pixel a pixel.
- **Classes de cena reconstruíveis testáveis**: cada classe só entra
  como “reconstruível” depois de provada no conjunto de referência.
  Classe inicial candidata: personagem 2D cutout + texto/HUD + câmera
  simples sobre fundo plano ou cenário 3D simples. Fora do provado até
  prova contrária: cena 3D com iluminação global, fotorealismo, física
  complexa, multidão, lip sync por fonema.
- **Conjunto fixo de vídeos de referência**: poucos vídeos conhecidos
  (duração, estilo, classe) versionados com o projeto, usados para
  medir fidelidade e como **conjunto de regressão de decupagem**: trocar
  modelo/provedor de visão roda o conjunto e compara; piora detectada
  bloqueia a troca até decisão humana.
- **Critério de sucesso Fase A/D**: um **caso concreto medido** (um
  vídeo de referência da classe inicial virando processo editável e
  vídeo original com fidelidade dentro do limiar), não “qualquer
  vídeo”. Universalidade se prova classe a classe.

## 5. Módulos do estúdio

### 5.1 Biblioteca de processos, formatos e PROCESS_LOCK
Item reutilizável por processo aprendido/criado: breakdown, style
guide, PROCESS_LOCK modular, skills e parâmetros que o produzem, regras,
incertezas, exemplos aprovados, licença de cada asset. Template
(definição: variáveis declaradas, restrições) separado de instância
(valores de um vídeo) — sem duplicar template por vídeo.

### 5.2 Roteiro
Tema solto → 3 propostas A/B/C (hook, beats, paleta, áudio) quando o
criador traz só ideia. Roteiro completo em tela — falas, animações,
tipo de animação — nunca só resumo. **Gate 2** antes de voz/código.
Correção de roteiro propaga para narração, legenda, capa e comentário.

### 5.3 Storyboard
Cenas com início/fim em **frames inteiros** + FPS do projeto; capítulos
clicáveis; legendas sincronizadas; variáveis por manifesto. Storyboard
é a fonte única: preview, render, QA e Modo IA leem o mesmo dado.
Histórico de versões do storyboard (voltar à versão aprovada), além do
undo/redo do preview.

### 5.4 Preview inteligente editável
Selecionar/arrastar/redimensionar/girar elemento direto no preview;
posição vira keyframe/variável no frame atual com interpolação;
propriedade ganha `locked` (manual vence IA); âncoras e safe zone com
snap e aviso; colisão/sobreposição sinalizada ao vivo; setas/legendas
acompanham; undo/redo; travar elemento; grade/guias; ajuste fino por
teclado e campos X/Y/escala/rotação. Preview é barato e separado do
render final — iterar não custa render.

### 5.5 Modo IA — edição conversacional com preview ao vivo
Chat/comandos dentro do estúdio. Edição rápida por **patches tipados**
sobre o Scene Graph (`set_var`, `upsert_keyframe`, `update_subtitle`,
`shift_beat`, `set_camera_key`, `set_light`…) aplicados localmente em
<50 ms, sem regenerar arquivo/código e sem tocar propriedade `locked`.
**Conflito de patch [CLAUDE]**: todo patch carrega `base_version` (a
`stateVersion` sobre a qual foi calculado, como um commit); patch com
base antiga é **rejeitado e reapresentado** sobre o estado atual —
nunca aplicado por cima. Vale para dois patches da IA no mesmo alvo e
para patch que chega enquanto o criador arrasta elemento no preview:
a edição manual em andamento vence, o patch volta para reavaliação. Criação ou
refatoração pesada é trabalho de skill, em sandbox/branch do projeto,
antes de substituir a cena ativa. Criador pausa, corrige, aprova/reabre
gate, desfaz etapa. Só o humano aprova gate.

### 5.6 Voz, legenda e áudio
Voz por formato, velocidade natural (nunca acelerar para caber), pausas
entre passos; legenda grande fora das faixas de UI da plataforma,
palavra-chave destacada, ortografia conferida por ser texto em código.
Boca de personagem 2D é visema (troca de formato), não lip sync por
fonema — não vender como lip sync real. Clone de voz só com aval por
vídeo + roteiro aprovado. Mixagem voz/trilha/efeitos com ducking e
loudness medido no export.

### 5.7 QA automático + gate de qualidade/conteúdo
QA determinístico desde o primeiro export: mesmo-frame, hash de frames
de referência com tolerância, ffprobe do MP4 final, safe zone,
sobreposição, auditoria de câmera (cena parada de frente reprova quando
o formato pede movimento), contact sheet sequencial inspecionável,
loudness, casos plantados em teste (câmera parada, sobreposição,
posição hardcoded). Separado do QA visual, o **gate de qualidade/
conteúdo** é revisão humana explícita do que o vídeo afirma/ensina/mostra
— vale para qualquer domínio (conta, fato, tradução, instrução), não só
matemática/inglês. QA reprovado volta para a skill dona.

### 5.8 Export e publicação
MP4 na pasta definida pelo criador, progresso e cancelamento visíveis,
capa no estilo do formato com texto do próprio vídeo, legenda de
postagem e primeiro comentário aprovados. Postagem assistida por
plataforma com conta confirmada antes e aval por vídeo; agendamento
registrado com link/status verificados depois. Métricas por vídeo
(views, retenção, salvamentos, comentários) ligadas a processo, hook e
horário alimentam sugestão de próximo tema — sem prometer views.

## 6. Catálogo de skills — uma para cada domínio

O motor é gigante porque o catálogo é extensível: skill nova entra pelo
registro (seção 7), sem recompilar UI. O orquestrador compõe por cena as
skills que o processo pede. Catálogo inicial (as 9 da casa viram as
primeiras entradas; domínios novos nascem como skills próprias):

### 6.1 Decupagem, entendimento e engenharia reversa
`video-frame-deconstructor` — frame a frame: beats, cortes, camadas,
style guide, storyboard. Skill-mãe do aprendizado de cena (seção 4).
`gravitu_reverse_scene` — engenharia reversa completa da casa
(gratuita/local, substitui a `reverse-any-video` Pro): compõe os
domínios 6.2–6.12 pelo orquestrador, reconstrói a cena editável
3D+2D `__seek(t)` e fecha com diff/QA contra a referência e
`REVERSE.md`. Conteúdo original; processo aprendido.

### 6.2 Câmera
Enquadramento, movimento (dolly, orbit, tracking, whip, punch-in),
keyframes/easing, shake semeado, profundidade/parallax, horizonte,
regra de nunca parar de frente quando o processo pede movimento.
Auditoria de câmera como critério verificável.

### 6.3 Modelagem 3D
Cenário procedural e por assets GLB: escala/orientação/origem no chão,
filtro de nós collider/luz embutidos, orçamento de polígonos/GLBs por
cena, bake para sprite, quando modelar vs. buscar pronto (6.11).

### 6.4 Luz e materiais
Fontes práticas, contraste quente×frio, fill, sombras dentro do
orçamento, gradiente de céu, vinheta, materiais PBR/textura, paleta
com hex amostrados do processo aprendido.

### 6.5 Desenho e rig 2D
Personagem cutout/billboard, rig mestre único `drawCharacter(ctx,
frame, params)`, line-boil determinístico, expressões por troca de
asset, braços/pernas articulados com gesto assimétrico e contido, mão
métrica, boca/visema, props relativos à mão, módulo character_rig do PROCESS_LOCK anti-deriva
(`video-model-lock-animator`, `video-3d-cutout`).

### 6.6 Animação e acting
Diretiva cronometrada por fala/beat: pose, humor, olhar e mão apontam
para o elemento citado; antecipação/squash/stretch; entrada/saída de
elementos; sincronia fala-ação; elemento citado entra quando é citado.

### 6.7 Partículas e efeitos
Partículas como função pura do frame com PRNG semeado, poeira/ faíscas/
chuva/confete, flashes, wireframe/revelação, pós (vinheta, grão,
desfoque) dentro do orçamento da máquina.

### 6.8 Tipografia e HUD
Legenda palavra a palavra ou por bloco, destaque de palavra-chave,
caixa/fonte/cor/contorno, safe zone por plataforma, texto desenhado
sem cobrir ilustração, ortografia conferida, capa no estilo do formato
(texto sempre do próprio vídeo).

### 6.9 Áudio e ritmo
Narração, dueto de vozes, trilha, efeitos sincronizados a beats,
ducking, loudness alvo, transcrição local como adaptador (modelo sob
demanda; tiny é impreciso para fala literal).

### 6.10 Roteiro e conteúdo
Propostas A/B/C, roteiro completo, adaptação de formato a tema novo,
tradução falada natural quando o vídeo pede, gate de qualidade/
conteúdo como critério humano registrado.

### 6.11 Busca de assets — onde buscar
Onde buscar modelos 3D, texturas, fontes, sons, ícones e referências;
licença de cada fonte (CC0, atribuição, comercial, proibido);
catálogo local primeiro (muse-kit 36 GLB CC0), download só com ação
explícita; asset de origem incerta sinalizado e substituível antes de
postar; registro de licença por asset no projeto.

### 6.12 QA e render
Auditorias determinísticas da seção 5.7, contact sheets, hash de
frames, ffprobe/loudness, render offscreen (seção 3), export e capa.
Passos determinísticos com critério por código; passos com LLM com
critério por amostragem/aprovação humana.

### 6.13 Roteamento e produção
`gravitu_video_code` como roteador tema→roteiro→stack→produção→QA;
`gravitu_engine`, `gravitu_hyperframes_production`,
`gravitu_reference_recreate`, `gravitu_minha_cidade` como entradas
iniciais do catálogo. Skill de nicho (ex.: um formato de aula) é
template sobre o motor, nunca parte do núcleo.

## 7. Contrato de skill — autoria e runtime

**Autoria** (4 regras da casa): descrição específica com gatilho;
proibições explícitas; corpo enxuto com detalhe em `references/`;
critério de pronto objetivo com verificação. `doctor` valida registro,
sincronização e regras.

**Manifesto da skill declara tipo e executor [CLAUDE + ANTIGRAVITY]**:
cada skill declara no manifesto (`skill.json`):
- `kind: deterministic | llm | hybrid` — fronteira explícita entre
  passo por código e passo com modelo;
- `runtime: builtin_rust | worker_node | worker_python |
  llm_executor` — `builtin_rust` para o instantâneo (ffprobe, contact
  sheet, QA, hash); `worker_*` como processo de longa duração/pool sob
  demanda mantido pelo Rust (sem cold-start por domínio);
  `llm_executor` como adaptador unificado de agentes/APIs com teto de
  tokens, retry e rate limit centralizados. Todos emitem o mesmo
  NDJSON para UI e fila.
- **Cache/idempotência só para determinística**: mesma entrada
  versionada = mesmo resultado, cacheável por hash de entrada. Skill
  com LLM garante **rastreabilidade**, não idempotência: registra
  modelo, versão, temperatura e seed quando o provedor permitir; saída
  é artefato gravado que o gate julga, nunca recomputação silenciosa.
  Híbrida declara quais passos são de cada tipo.
- **Cancelar run LLM já paga não devolve custo [CLAUDE]** — declarado
  na UI antes de rodar, junto do teto de custo.

**Runtime**: processo controlado pelo Rust conforme o `runtime`
declarado; entrada `run_input.json` (projeto, estado dos gates, teto de
custo/tokens, timeout, versões de entrada, `base_version` do estado);
saída NDJSON estruturada (`log`, `progress`, `cost`, `artifact`,
`patch`, `gate_request`, `error` com taxonomia). Entrada/saída tipadas
(JSON Schema), efeitos colaterais declarados, ferramentas permitidas
por skill. Gate trava no orquestrador/Rust em `awaiting_gate` até
clique humano — skill propõe, nunca se autoaprova. Scripts
determinísticos locais e agentes de IA usam a mesma fila, UI de log e
cancelamento.

**Tabela de critérios de gate [CLAUDE]**: quem decide o que é “pronto”
para cada gate é o orquestrador, por tabela de critérios por tipo de
artefato mantida **fora das skills** (skill não redefine o próprio
critério de aprovação):

| Gate | Artefato | Critérios mínimos para apresentar ao humano |
|---|---|---|
| Gate 1 — decupagem | `BREAKDOWN.md` + storyboard | beats sem lacuna início→fim; cortes classificados; camadas por cena; incertezas marcadas; orçamento de quadros respeitado ou parcial declarada |
| Gate 2 — roteiro | roteiro completo | falas + animações + tipo de animação por beat; duração estimada; nenhuma fala sem beat |
| Gate 3 — PROCESS_LOCK | módulos do lock | módulos exigidos pelo processo presentes e versionados; personagem só se a cena pede |
| Gate QA | MP4 + contact sheet | hash/determinismo, ffprobe, safe zone, sobreposição, câmera, loudness verdes ou reprovações listadas |
| Gate conteúdo | vídeo final | afirmações/ensino conferidos por humano (qualquer domínio) |
| Gate publicação | capa + legenda + 1º comentário | texto exato aprovado, conta confirmada, aval por vídeo |

Critério automático reprovado nem chega ao humano como “pronto”: volta
para a skill dona com o motivo.

## 8. Modelo de dados

Tempo canônico em **frames inteiros**; FPS e resolução são propriedade
do projeto. Segundos são só exibição.

- **Projeto**: id, processo/template de origem, status
  (fila/ativo/aguardando gate/concluído), FPS, resolução, storyboard,
  variáveis, artefatos, versão de schema.
- **Template × instância**: template declara variáveis, restrições e
  skills do processo; instância guarda valores de um vídeo.
- **Cena**: id, frame inicial/final, beat dominante, câmera, luzes,
  elementos, legendas, áudio. Beat é marca dentro da cena (transição,
  entrada, fala), não dono concorrente do tempo.
- **Elemento**: id, tipo (3D/2D/tipografia/partícula/áudio), asset ou
  desenho, transform via `getTransform`, camada/z, âncoras.
- **Variável**: nome, tipo (número/texto/cor/posição/asset), valor,
  onde aparece, `locked` quando ajuste manual.
- **Keyframe**: elemento, frame, X/Y/escala/rotação/opacidade, origem
  (manual/IA/skill), `locked` por propriedade, interpolação.
- **Câmera/luz**: keyframes próprios com easing; cortes e punch-ins
  como eventos de frame.
- **Scene Graph**: JSON declarativo de nós fechados/versionados
  (`CameraRig`, `Stage3D`, `MeshGLB`, `LightRig`, `CutoutRig2D`,
  `Sprite2D`, `VectorShape`, `ParticleEmitter`, `Typography`,
  `AudioTrack`, `PostFX`), schema versionado; skill emite/patcha JSON,
  nunca JS solto. **Schema v1 fecha na Fase A com 5–6 nós mínimos**
  (`CameraRig`, `Stage3D`/`MeshGLB`, `Sprite2D`, `VectorShape`,
  `Typography`, `AudioTrack`) para destravar B/C/D sem reescrever o
  motor [ANTIGRAVITY].
- **Estado versionado**: `stateVersion` monotônica por projeto; render,
  hash e patch registram a versão usada; patch com `base_version`
  antiga é rejeitado/reapresentado.
- **Processo aprendido**: fonte de referência (não cópia), breakdown,
  style guide, PROCESS_LOCK modular, skills+parâmetros que reconstruem,
  regras, incertezas, licenças, classe de cena e fidelidade medida.
- **Gate**: entidade com estado (pendente/aprovado/reprovado/reaberto),
  quem aprovou, quando, versão aprovada do artefato.
- **Skill run**: skill+versão, entrada versionada, saída, artefatos,
  log, custo/tempo, gate resultante, idempotência.
- **Patch**: tipo, alvo, valor, autor (humano/agente/skill),
  `base_version`, aplicado ou rejeitado pelo orquestrador, com motivo.
- **Publicação**: plataforma, conta, link, horário, capa, legenda,
  primeiro comentário, métricas.

Persistência: fonte de verdade por dado (seção 3) — cena/roteiro/lock
só no JSON da pasta (diffável, legível por agentes, versionável em
Git); fila/runs/publicações/métricas/cache só no `studio.db`, índice
reconstruível a partir da pasta. Um único escritor enforçado: o
orquestrador, com lock e detecção de edição externa.

## 9. Segurança, direitos e custo

- Aprendizado extrai processo/técnica; reconstrução é original em
  personagem, texto, voz, música e marca. Risco de plataforma por
  semelhança de formato existe mesmo sem cópia — gate humano avalia.
- Asset só entra com licença registrada; origem incerta é sinalizada e
  substituível antes de postar. Busca de asset declara fonte e licença
  (seção 6.11).
- Vídeo de referência e roteiros enviados a APIs de modelo: confirmar
  termos de uso comercial e retenção de cada provedor antes de uso em
  produto vendável.
- Credenciais nunca em chat/arquivo de projeto; conta confirmada antes
  de agir logado; publicação só com aval e texto exato aprovado.
- Custo visível antes de rodar: tokens, quadros de decupagem, render,
  downloads pesados — com teto por run e orçamento-alvo por vídeo
  **[JULIANO]** ❓ (R$ por vídeo de template e por vídeo aprendido).

## 10. Fases — implementação enxuta, motor sem teto

A primeira implementação prova o núcleo ponta a ponta; o desenho acima é o
motor completo. Cortar escopo da primeira implementação não limita o motor a nicho nenhum.

| Fase | Entrega | Pronto quando |
|---|---|---|
| 0 | Esta especificação v2 | Decisões da seção 12 fechadas ou com dono |
| 0.5 | **Spike de render híbrido** no PC do Juliano, programado pelo Antigravity e coordenado/revisado por Jokeborg+Claude: cena 30s 1080×1920@30fps, 1 GLB Three.js + personagem/HUD Canvas2D + câmera em movimento, `__seek(t)`, composição 3D+2D no mesmo tick, canal binário → FFmpeg (WebCodecs testado se suportado) | Tempo total, tempo/frame, RAM pico, hash idêntico em 2 execuções, ffprobe conferido; relatório com veredito go/no-go da Fase A revisado por Jokeborg+Claude |
| A | Shell + motor unificado + **schema v1 do Scene Graph (5–6 nós mínimos)** + 1 cena/template qualquer + preview com variáveis + export local + QA básico | Um vídeo ponta a ponta no PC do Juliano; mudar variável e ver reagir; MP4 confere ffprobe/hash; schema versionado publicado no repo |
| B | Storyboard completo + preview inteligente (`locked`, patches) | Arrastar elemento, exportar onde soltou; IA não sobrescreve ajuste travado |
| C | Orquestrador + runtime de skills + Modo IA por patches + gates | Vídeo atravessa roteiro→QA→export pela UI/Modo IA, log e custo por skill |
| D | **Aprendizado de cena**: ingestão local com filtro scene-detect/SSIM + cache por hash, decupagem frame a frame com orçamento de quadros, biblioteca de processos/PROCESS_LOCK, reconstrução original | **Caso concreto medido**: vídeo de referência da classe inicial (personagem 2D + texto + câmera simples) vira processo editável 3D+2D e vídeo original, fidelidade dentro do limiar no conjunto de referência, QA verde |
| E | Catálogo de skills de domínio completo (seção 6) + busca de assets com licença | Cena nova compõe skills de câmera/luz/acting/partículas sem código novo de UI |
| F | Publicação assistida + métricas + grade de volume | Semana de produção com roteiros em lote e medição por processo; volume é meta de uso, não de arquitetura |

Nota: a prova de conceito da Fase A já existe dentro do Nova (Fase 1
Gravitu, v0.4.31). O estúdio novo reaproveita aprendizado e peças
declaradas, não necessariamente a UI do Nova. Nova continua como editor
de timeline em paralelo até decisão contrária **[JULIANO]** ❓.

## 11. Riscos e limites honestos

- Render local em PC modesto: tempo só se mede na máquina (Fase 0.5);
  VM com GPU software leva dezenas de minutos por 60s.
- Determinismo pixel-idêntico vale por máquina/build/driver; entre
  máquinas, hash com tolerância, não igualdade absoluta.
- Decupagem frame a frame com visão consome tempo/tokens; orçamento de
  quadros por vídeo é obrigatório, vídeo longo vai por trechos.
- Entender processo não é reproduzir qualquer coisa: fotorealismo,
  física complexa, multidão e lip sync por fonema estão fora do provado.
- GLB sem Draco/KTX2/morph no loader próprio; poucos modelos animados;
  orçamento 3D apertado no Intel HD.
- Personagem 2D cutout exige gesto contido, mão métrica e QA sequencial
  (a mesa v1 provou o custo de pular isso).
- Volume alto (ex.: 42 vídeos/semana) não é regime demonstrado; gargalo
  é aprovação + QA humano, não render.
- Catálogo gigante de skills pode virar coleção sem dono: cada skill
  tem dono, critério verificável e `doctor` verde, ou sai do catálogo.
- Dependência de APIs de visão na decupagem: custo, latência, rate
  limit e troca de modelo podem mudar qualidade sem aviso — conjunto de
  regressão de decupagem (seção 4) é obrigatório antes de trocar modelo.
- Canal binário de frames é peça crítica nova: backpressure mal feito
  estoura RAM ou trava render; o Spike 0.5 mede isso no hardware real.
- Assinatura de código para vender: SmartScreen aceitável em beta
  pessoal; obrigatório assinar para distribuição comercial.

## 12. Decisões abertas

Para **Juliano**:
1. ❓ Nome do estúdio/motor; produto vendável desde o início ou
   ferramenta pessoal primeiro (adiar nome não bloqueia Fase 0.5/A).
2. ❓ Nova em paralelo como editor de timeline ou absorção com o tempo
   (Claude recomenda paralelo).
3. ❓ Teto de projetos ativos é regra de produto ou herança do Nova?
4. ❓ Orçamento-alvo em R$ por vídeo (template e aprendizado de cena),
   mostrado antes de rodar.

Para a **arquitetura** (Claude/Antigravity/Jokeborg):
5. ❓ Onde agentes rodam e metas de latência do Modo IA (seção 3).
6. ❓ Resultado do Spike 0.5 (Antigravity programa, Jokeborg coordena, Jokeborg+Claude revisam) fecha render, canal binário/WebCodecs e orçamento 3D; Fase A não começa sem esse veredito.
7. ❓ Provedores de modelo: termos comerciais, retenção, custo por
   quadro de decupagem.

Fechadas na v1 pelas revisões: render offscreen sem captura de janela;
spike antes de construir; `locked` por propriedade; patches tipados;
contrato de runtime de skill com gates no orquestrador; persistência
híbrida JSON+SQLite; tempo em frames inteiros; template × instância;
gate como entidade; QA determinístico cedo; gate de qualidade/conteúdo
genérico; ferramentas externas como adaptadores sob demanda; escopo de
implementação enxuto sem limitar o motor.

Fechadas nesta v2 pela rodada v1: interface estável × catálogo que
cresce; Scene Graph JSON com nós fechados/versionados (schema v1 na
Fase A, 5–6 nós); skill com `kind` + `runtime` no manifesto, cache só
determinístico e rastreabilidade LLM; decupagem com filtro local
scene-detect/SSIM + cache por hash + orçamento de quadros com parcial
declarada; canal binário de frames com backpressure + composição
3D+2D no mesmo tick + áudio em pipeline próprio; estado versionado e
patch com `base_version`; tabela de critérios de gate do orquestrador;
fonte de verdade por dado JSON×SQLite + único escritor enforçado com
detecção de edição externa; PROCESS_LOCK modular no lugar do
MODEL_LOCK; métrica de fidelidade + classes reconstruíveis + conjunto
fixo de referência/regressão + caso concreto medido como sucesso;
divisão Antigravity programa / Jokeborg coordena / Jokeborg+Claude
revisam.

---

## O que mudou da v1 para a v2

1. **Divisão de trabalho do Juliano**: Antigravity programa no PC dele;
   Jokeborg coordena o Antigravity (tarefa, acompanhamento, cobrança de
   relatório/números); Jokeborg+Claude revisam resultado/código/números;
   Juliano decide os gates. Medição na VM é só referência declarada.
2. **Interface estável × catálogo** [CLAUDE]: contrato de skill, Scene
   Graph, `getTransform`, patches e critérios de gate são a interface;
   skills de domínio crescem sem tocar o núcleo.
3. **Scene Graph JSON declarativo** [ANTIGRAVITY]: nós fechados e
   versionados; skill emite/patcha JSON, nunca JS solto por vídeo;
   schema v1 com 5–6 nós mínimos fecha na Fase A.
4. **Render físico honesto** [ANTIGRAVITY]: canal binário de frames
   HTTP/WS 127.0.0.1 → Rust → FFmpeg com backpressure (nunca
   `invoke()`), composição Three.js+Canvas2D no mesmo tick, áudio
   pré-mixado em WAV e muxado.
5. **Spike 0.5 híbrido de verdade**: 30s, GLB + HUD Canvas2D + câmera,
   tempo/RAM/hash/ffprobe no PC do Juliano — Canvas2D simples não vale.
6. **Contrato de skill completo**: `kind: deterministic|llm|hybrid` +
   `runtime` no manifesto, sem cold-start por domínio, cache só
   determinístico, rastreabilidade LLM, cancelamento pago declarado.
7. **Decupagem com orçamento**: filtro local scene-detect/SSIM antes da
   visão, cache por hash, teto de quadros com análise parcial declarada.
8. **Aprendizado medido** [CLAUDE]: métrica de fidelidade, classes
   reconstruíveis testáveis, conjunto fixo de referência/regressão,
   sucesso = caso concreto medido, não “qualquer vídeo”.
9. **Estado e conflito fechados**: `stateVersion`, patch com
   `base_version` rejeitado/reapresentado, fonte de verdade por dado
   JSON×SQLite, único escritor enforçado com detecção de edição externa.
10. **PROCESS_LOCK modular** no lugar do MODEL_LOCK (personagem
    opcional) e **tabela de critérios de gate** do orquestrador.
