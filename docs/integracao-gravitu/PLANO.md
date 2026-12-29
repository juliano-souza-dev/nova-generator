# Plano de integração — Sistema Gravitu dentro do Nova Generator

Data: 2026-12-29 · Status: **plano + mockup para aval do Juliano. Nada implementado ainda.**

Atualização 2026-12-29 (pedido do Juliano): entram **Modo IA em tempo real**, **área de clonagem de formato** (vídeo modelo → análise total com a skill correta) e **runtime de skills dentro do Nova, como no Claude** e **preview inteligente editável** (arrastar/redimensionar/girar elementos direto no preview, cena recalculando) — o Nova vira a bancada onde o Jokeborg trabalha com skills, não só um editor com templates.

## O que entra

O sistema que nasceu no Jokeborg vira um **modo de animação por código** dentro do Nova:

- **Motor Gravitu determinístico** (`my-video-engine/engine/`, ~1.600 linhas JS): `runtime.js` (`__seek(t)`, função pura do tempo), `camera-rig.js`, `sprite-rig.js`, `glb-loader.js`, `audio-mixer.js`, `render.js`.
- **Orquestrador com gates** (`orquestrador.md` + `agents.json`): decupador → roteirizador → model-lock → construtor → animador → QA → entrega, com Gate 1/2/3 de aval.
- **Skills de produção** (`skills/`, 8 skills da casa): viram presets/checklists do modo, não texto solto.
- **muse-kit**: 36 modelos GLB CC0 (26 MB) + catálogo com escala/orientação.
- **Templates provados**: porcentagem v3, regra de três, quadro-gelo ANIM-23 (JUST/STILL/RIGHT/BACK/OVER/MISS publicados).

Fluxo dentro do Nova: **roteiro aprovado → storyboard → variáveis editáveis → preview com câmera → QA → export visível**, sem depender da VM do Jokeborg.

## Arquitetura — onde cada peça entra no Nova

Nova hoje: Tauri 2 + React (features em `apps/desktop/src/features/`: audio, media, settings, tasks, ttk) + Rust (`src-tauri/src/`: media, transcription, translation, runtime). FFmpeg já é gerenciado pelo próprio Nova (`media_tools.rs` baixa/valida o build). O ARCHITECTURE.md manda: feature dona dos próprios modelos, React coordena tela, comandos Tauri finos, domínio sem depender de React/Tauri/FFmpeg, recursos instalados sob demanda com ação explícita.

| Peça Gravitu | Onde entra no Nova | Como |
|---|---|---|
| Motor JS (`runtime/camera-rig/sprite-rig/glb-loader`) | Nova feature `features/gravitu/` (React) + `src/gravitu-engine/` (TS/JS puro) | Porta direta: o motor já é JS de navegador (Canvas2D + Three.js). Roda no WebView do Tauri. `__seek(t)` vira API interna do preview. |
| Templates (porcentagem, regra de três, ANIM-23) | `features/gravitu/templates/` | Cada template = pasta com `storyboard.json` + `lib/` + manifesto de variáveis editáveis. Formato atual dos projetos Gravitu já é esse — reaproveita sem reescrever cena. |
| Storyboard/cenas/legendas | Documento do projeto Nova (versionado) | `storyboard.json` (chapters + captions) entra como seção do documento do projeto, respeitando o contrato versionado do Nova. |
| Variáveis editáveis | Painel React da feature | Manifesto por template declara variáveis (número, texto, cor, @handle); painel gera os campos; mudança chama `setVars` + `__seek(t)` — preview ao vivo, sem render. |
| Preview 9:16 com câmera | WebView (Canvas/WebGL) | Mesmo código do render, em tempo real. Barra compacta nunca substitui o preview (regra da casa). |
| Render/export | Rust: comando Tauri fino → FFmpeg do Nova | Frames capturados do WebView (ou headless) em sequência determinística → pipe pro FFmpeg já gerenciado pelo Nova → MP4 na pasta definida (`06-exportados`), com progresso visível e cancelamento. Substitui o `render.js`/Playwright da VM. |
| Áudio (voz + trilha + SFX) | `audio-mixer` portado para filtro FFmpeg no Rust | A lógica de mix (ducking/fades/delay) já é `-filter_complex`; reaproveita a receita, troca o executor. Voz continua vindo do fluxo atual (TTS fora/Nova voice). |
| muse-kit 36 GLB (26 MB) | Recurso opcional sob demanda | Não embutir no instalador: pacote baixável pela tela de recursos do Nova (política do ARCHITECTURE.md), com catálogo JSON (escala/orientação/filtro collider-light já catalogados). |
| Orquestrador + gates | UI de etapas na feature + `agents.json` como dado | Etapas viram checklist com gates clicáveis (roteiro aprovado? model-lock? QA?). Modo IA opera por comandos internos nas mesmas etapas. |
| Skills | Presets/checklists por formato | Cada skill vira preset (ex.: "Quadro-Gelo Contexto", "Matemática Visual", "3D Cutout") com regras embutidas: zona segura, sem sobreposição, câmera em movimento, auditoria automática. |
| QA (auditoria câmera/sobreposição/determinismo) | Validador JS + contact sheet | Scripts de QA atuais rodam sobre snapshots do preview; resultado aparece na etapa QA antes do export. |
| Laboratório de clonagem (“Clonar formato”) | Nova área `features/gravitu/clone-lab/` + Rust (ffprobe/FFmpeg/Whisper local) | Arrastar vídeo ou colar link → análise automática com `video-frame-deconstructor`: ffprobe, contact sheets, beats quadro a quadro, câmera/cenário/personagens/luz/transições/tipografia/legenda/áudio/ritmo → `BREAKDOWN.md` + `storyboard.js` + style guide (hex/posições/tempos), incertezas marcadas “não confirmado”. |
| Runtime de skills (como no Claude) | `features/gravitu/skills/` + registro `skills.json` versionado | Cada skill da casa vira unidade executável/orquestrável: descrição/gatilho, entradas, saídas, proibições e critério de pronto (as 4 regras). Orquestrador escolhe a skill por tarefa; logs ao vivo mostram o que cada skill está fazendo; artefato de cada etapa clicável. |
| Preview inteligente editável | Camada de edição sobre o preview 9:16 (React) + variáveis/keyframes no storyboard | Selecionar e arrastar/redimensionar/girar elemento direto no preview; posição vira variável/keyframe, âncoras/safe zone respeitadas, colisão sinalizada, setas/legendas acompanham, undo/redo, travar, grade/guias, ajuste fino por teclado e campos X/Y/escala/rotação. |
| Modo IA em tempo real | Painel de chat/comandos na feature + comandos internos | Jokeborg cria/edita cena, variáveis e storyboard dentro do Nova; preview reage via `__seek(t)` enquanto ele trabalha; Juliano vê acontecendo, pausa, corrige e aprova gates sem sair da tela. |
| Fila/cap 5 | Módulo `projects`/`tasks` existente | Projeto Gravitu é projeto Nova: conta no teto de 5, excedente na fila única. |

### Reaproveita vs reescreve

- **Reaproveita como está:** motor JS (runtime, camera-rig, sprite-rig, glb-loader), templates e cenas, `storyboard.json`, catálogo muse-kit, `agents.json`, receitas de áudio, validadores de QA.
- **Adapta:** `render.js` (Playwright/VM → captura WebView + FFmpeg do Nova), `server.js`/Studio (some — a UI é o Nova), CLI `./gravitu` (vira comandos internos do Modo IA).
- **Escreve novo:** feature React (templates, storyboard, variáveis, gates, fila), comandos Tauri de render/export com progresso, manifesto de variáveis por template, instalador do pacote muse-kit.


## Área de clonagem — “Clonar formato” (laboratório de referência)

Juliano envia um **vídeo modelo** (arrastar arquivo ou colar link) e o Nova faz a **análise total**, extraindo tudo com a skill correta — sem ele precisar pedir peça por peça.

1. **Ingestão:** upload/arrastar ou link; o Nova baixa/copia pra pasta do projeto (download/corte avulso não ocupa vaga), roda `ffprobe` (resolução, fps, duração, codecs, loudness) e gera contact sheets + janelas em fps nativo ao redor de transições e entradas de texto.
2. **Decupagem automática — skill `video-frame-deconstructor`:** beats quadro a quadro com tempo exato (frame/fps), distinguindo corte seco, jump cut, punch-in, flash de 1–3 frames, wipe e transição de luz. Cinco camadas por cena: câmera/enquadramento; cenário/luz; personagens/ação; overlays/HUD/legendas; áudio/ritmo.
3. **Artefatos gerados e clicáveis:** `BREAKDOWN.md` (ficha técnica + tabela beat a beat + mapa de camadas 3D/2D/assets), `storyboard.js` pronto pro motor, style guide com hex amostrados, posições normalizadas, escala, caixa/fonte/cor/contorno da legenda e frame exato de entrada/saída de cada elemento. O que não der pra confirmar (fonte, fala literal, easing) sai marcado **“não confirmado”** — nunca inventado.
4. **Gate 1 — mostrar antes de recriar:** a decupagem aparece na tela pra aval do Juliano. Nada é recriado sem ele aprovar o entendimento do modelo.
5. **Recriação original:** com o formato entendido, `video-model-lock-animator` congela o `MODEL_LOCK` (DNA do personagem, mundo/câmera, tipografia/HUD) e o roteiro **original** é aprovado antes de voz/código (Gate 2). Copia-se **estilo e mecânica** — nunca o vídeo, personagem, texto, voz, música ou marca do modelo. QA anti-deriva e anti-sobreposição em frames sequenciais antes do export.


## Preview inteligente editável — ajuste fino direto no preview

Juliano não precisa pedir ajuste em texto nem mexer em código: ele **pega o elemento no preview e move**. A cena recalcula “automagicamente” ao redor do ajuste.

- **Selecionar e manipular:** clicar num elemento (número, barra, seta, placa, personagem, legenda) mostra alças de arrastar, redimensionar e girar, com nome do elemento e camada.
- **Posição vira dado, não desenho:** soltar o elemento grava X/Y/escala/rotação como variável ou keyframe no `storyboard.json` — o mesmo dado que o Modo IA e o render leem. Nada de ajuste “só na tela” que some no export.
- **Sincronia com a timeline:** mover um elemento num instante `t` cria/ajusta o keyframe naquele `t`, com interpolação pros keyframes vizinhos. Determinismo intacto: mesmo `t` continua dando o mesmo frame via `__seek(t)`.
- **Âncoras e safe zone respeitadas:** elemento ancorado (ex.: legenda na faixa segura, placa no rodapé) avisa ao sair da zona segura do TikTok/Shorts e pode grudar de volta (snap) nas guias; grade e guias ligáveis no preview.
- **Colisão/sobreposição sinalizada na hora:** arrastar um elemento sobre outro ou sobre texto acende o aviso de sobreposição (a regra “zero sobreposição” virando feedback ao vivo, não só QA no fim). Setas e legendas ligadas ao elemento acompanham o movimento e reapontam sozinhas.
- **Ajuste fino:** setas do teclado movem 1px (Shift = 10px), campos numéricos X/Y/escala/rotação editáveis, travar elemento pra não mover sem querer, desfazer/refazer por etapa.
- **Modo IA respeita a mão dele:** ajuste manual vira contexto — o Jokeborg lê o keyframe novo e continua a partir dele, sem desfazer nem “corrigir” o que o Juliano moveu. Se o ajuste quebrar uma regra da skill (safe zone, sobreposição), ele avisa e propõe, não reverte sozinho.
- **Vale pra tudo:** template pronto, cena clonada de formato e cena criada pelo Modo IA usam a mesma camada de edição.

## Runtime de skills dentro do Nova (como no Claude)

O Nova passa a hospedar as skills como o Claude hospeda: registro, gatilho, execução orquestrada e log visível.

- **Registro de skills** (`skills.json` versionado junto do app): `gravitu_video_code` (roteador), `video-frame-deconstructor`, `video-model-lock-animator`, `video-3d-cutout`, `gravitu_hyperframes_production`, `gravitu_engine`, `gravitu_minha_cidade`, `gravitu_reference_recreate` — cada uma com descrição/gatilho, entradas, saídas, proibições explícitas e critério de pronto verificável (as 4 regras da casa; `doctor` valida).
- **Orquestrador escolhe a skill por tarefa:** “clona esse formato” → deconstructor; “anima esse roteiro sem perder o personagem” → model-lock; “3D com boneco 2D” → video-3d-cutout; tema solto → roteador propõe A/B/C. Juliano pode forçar uma skill pelo nome/código.
- **Execução com gates:** cada etapa mostra entrada, saída e gate de aprovação (Gate 1 decupagem, Gate 2 roteiro, Gate 3 model-lock, QA, entrega). Gate reprovado volta pra etapa dona, sem refazer o resto.
- **Logs em tempo real:** painel mostra o que cada skill está fazendo agora (“extraindo frames 0–8s…”, “amostrando hex da legenda…”), com tempo decorrido e custo quando houver (tokens/render).
- **Artefatos por etapa clicáveis:** BREAKDOWN, storyboard, MODEL_LOCK, contact sheet, QA — abrir, comparar e aprovar sem sair do Nova.
- **Skills editáveis e versionadas:** fonte das skills vive no repo (como hoje no Gravitu), sincroniza pro app; skill nova entra pelo mesmo registro, sem recompilar a UI.

## Modo IA em tempo real — Jokeborg criando dentro do Nova

- **Chat/comandos dentro do Nova:** Juliano pede em linguagem natural (“troca o exemplo pra 40% de 800”, “clona esse vídeo”, “deixa a câmera orbitando nessa cena”) e o Jokeborg executa por comandos internos do Modo IA — nunca terminal piscando, nunca fora da tela.
- **Criação ao vivo:** cena, variáveis, storyboard e legendas mudam na frente dele; preview busca o instante exato via `__seek(t)` a cada edição. Ele vê o vídeo nascer, não recebe um arquivo pronto sem contexto.
- **Controle dele:** pausar a execução, corrigir no meio (“para, o personagem tá errado”), aprovar/reabrir gate, desfazer etapa. Correção propaga pra roteiro/narração/legenda/capa — não sobrevive versão errada.
- **Render/export no Nova:** aprovado o QA, exporta MP4 1080×1920 pra pasta definida com progresso visível; postagem continua exigindo aval por vídeo.

## Fases — ordem e critério de pronto verificável

### Fase 1 — Preview vivo de 1 template (prova de encaixe)
Motor JS dentro do Nova + template porcentagem carregando, preview 9:16 com play/seek e variáveis editáveis (trocar 250/30% muda a cena ao vivo).
**Pronto quando:** no PC do Juliano, abrir o Nova, escolher "Porcentagem sem conta", mudar os números e ver o preview reagir sem render; seek determinístico (mesmo t = mesmo frame).

### Fase 2 — Export local
Render determinístico frame a frame + FFmpeg do Nova → MP4 1080×1920/30fps na pasta `06-exportados`, progresso visível, cancelável.
**Pronto quando:** exportar a porcentagem no PC dele e o MP4 bater com o da VM (duração, resolução, áudio, frames conferidos), sem terminal piscando.

### Fase 3 — Templates + storyboard + preview inteligente editável
Regra de três e quadro-gelo ANIM-23 como templates; lista de cenas do storyboard clicável (pular pra cena), legendas editáveis, variáveis por template; camada de edição no preview (arrastar/redimensionar/girar, keyframe no `t` atual, safe zone/colisão ao vivo, undo/redo, travar, grade/guias, campos X/Y/escala/rotação).
**Pronto quando:** produzir uma variante nova de cada template só trocando variáveis/textos, sem tocar em código; e arrastar a placa final da porcentagem pra outro lugar no preview, ver seta/legenda acompanharem, exportar e o MP4 sair com o elemento onde ele soltou.

### Fase 4 — Orquestrador, gates, fila e runtime de skills
Etapas com gates na UI, cap de 5 projetos + fila única valendo pro modo, registro de skills executável (orquestrador escolhe a skill, logs ao vivo, artefatos clicáveis) e Modo IA operando por comandos internos (criar projeto do template, aprovar gate, exportar).
**Pronto quando:** um vídeo novo atravessar roteiro→storyboard→preview→QA→export só pela UI/Modo IA, com gates registrados e log mostrando qual skill fez cada etapa.

### Fase 5 — muse-kit + QA automático
Pacote de 36 GLB instalável sob demanda, seletor de modelos com escala do catálogo, auditoria de câmera/sobreposição e contact sheet na etapa QA.
**Pronto quando:** cena com GLB do muse-kit renderizar no PC dele sem caixa branca de collider e QA barrar cena com câmera parada/sobreposição plantada de propósito.

### Fase 6 — Área de clonagem (“Clonar formato”)
Upload/link de vídeo modelo → ffprobe + contact sheets → decupagem com `video-frame-deconstructor` → `BREAKDOWN.md` + `storyboard.js` + style guide na tela, Gate 1 de aval antes de qualquer recriação.
**Pronto quando:** arrastar um vídeo modelo de ~45s e receber a decupagem completa (beats, 5 camadas, hex/posições/tempos, incertezas marcadas) dentro do Nova, sem abrir terminal nem sair do app.

### Fase 7 — Modo IA em tempo real + recriação original
Chat/comandos no Nova com Jokeborg criando/editando ao vivo (preview via `__seek(t)`, pausa/correção/gates), model-lock congelado e roteiro original aprovado antes de voz/código; recriação copia estilo/mecânica, nunca o modelo.
**Pronto quando:** a partir de uma decupagem aprovada, produzir um vídeo original no mesmo formato só conversando no Modo IA, com QA anti-deriva/sobreposição verde e export na pasta definida.

## Riscos e limites honestos

- **Render no PC dele vs VM:** na VM (GPU software) 60s levam dezenas de minutos com `--workers 1`. No PC do Juliano o WebView usa GPU de verdade — deve ser bem mais rápido, mas **só a Fase 2 mede isso**; não prometo tempo antes de medir na máquina dele (1366×768, hardware modesto).
- **Captura de frame do WebView:** é o ponto técnico mais sensível. Se a captura via Tauri/WebView2 não der frame exato 1080×1920 determinístico, plano B é render headless empacotado (Chromium) — mais pesado. Fase 1/2 existem pra provar isso cedo, antes do resto.
- **muse-kit 26 MB:** fora do instalador, download opcional. Só 3 dos 36 GLB têm animação embutida; resto é estático (mexe a câmera/objeto, não o modelo).
- **GLB sem Draco/KTX2/morph:** loader próprio não lê compressão; exportar do Blender sem compressão, como hoje.
- **Lip sync é visema** (troca de formato de boca), não fonema a fonema. Não vender como lip sync real.
- **Personagem 2D cutout** continua com os limites conhecidos: gesto contido, mão métrica, QA quadro a quadro obrigatório — a mesa v1 provou que contact sheet sozinha não basta.
- **Updaters/bugs atuais do Nova** (latest.json 403, transcrição local, export só em foreground) não são resolvidos por esta integração; o modo novo nasce sem depender deles, mas release continua precisando do fluxo atual.
- **Clonagem consome tempo e tokens:** análise quadro a quadro de um vídeo de 45s gera dezenas de contact sheets e janelas em fps nativo; na VM isso levou uma sessão inteira de agente. No Nova, a extração de frames é local e rápida, mas a leitura visual (o que cada frame significa) continua custando tempo/tokens do modelo — o painel mostra custo e progresso, e vídeo longo pode ser analisado por trecho.
- **Áudio do modelo:** transcrição local é Whisper tiny (rápido, impreciso em fala literal); fala exata do modelo pode sair “não confirmado”. Modelo maior (base/small) é download opcional sob demanda, com aval.
- **Direitos autorais:** a área de clonagem aprende formato/estilo/mecânica. Personagem, texto, voz, música, logo e marca do vídeo modelo **não** são copiados — recriação é sempre com roteiro e personagens originais, e nada é postado sem aval por vídeo.
- **Duas fontes de verdade durante a transição:** até a Fase 3, template corrigido na VM precisa ser recopiado pro Nova. Depois, o Nova vira a casa e o Gravitu da VM vira laboratório.

## Decisão para aprovar a Fase 1

Aprovar o mockup (tela do modo Gravitu no Nova) e autorizar a Fase 1: motor + template porcentagem com preview vivo e variáveis no Nova, **sem push/release** até ele ver rodando no PC dele. Se o mockup estiver no caminho errado (layout, nome do modo, ordem das fases), corrigir agora é barato; depois da Fase 2, caro.
