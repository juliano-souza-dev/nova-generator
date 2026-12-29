# Plano de integração — Sistema Gravitu dentro do Nova Generator

Data: 2026-12-29 · Status: **plano + mockup para aval do Juliano. Nada implementado ainda.**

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
| Fila/cap 5 | Módulo `projects`/`tasks` existente | Projeto Gravitu é projeto Nova: conta no teto de 5, excedente na fila única. |

### Reaproveita vs reescreve

- **Reaproveita como está:** motor JS (runtime, camera-rig, sprite-rig, glb-loader), templates e cenas, `storyboard.json`, catálogo muse-kit, `agents.json`, receitas de áudio, validadores de QA.
- **Adapta:** `render.js` (Playwright/VM → captura WebView + FFmpeg do Nova), `server.js`/Studio (some — a UI é o Nova), CLI `./gravitu` (vira comandos internos do Modo IA).
- **Escreve novo:** feature React (templates, storyboard, variáveis, gates, fila), comandos Tauri de render/export com progresso, manifesto de variáveis por template, instalador do pacote muse-kit.

## Fases — ordem e critério de pronto verificável

### Fase 1 — Preview vivo de 1 template (prova de encaixe)
Motor JS dentro do Nova + template porcentagem carregando, preview 9:16 com play/seek e variáveis editáveis (trocar 250/30% muda a cena ao vivo).
**Pronto quando:** no PC do Juliano, abrir o Nova, escolher "Porcentagem sem conta", mudar os números e ver o preview reagir sem render; seek determinístico (mesmo t = mesmo frame).

### Fase 2 — Export local
Render determinístico frame a frame + FFmpeg do Nova → MP4 1080×1920/30fps na pasta `06-exportados`, progresso visível, cancelável.
**Pronto quando:** exportar a porcentagem no PC dele e o MP4 bater com o da VM (duração, resolução, áudio, frames conferidos), sem terminal piscando.

### Fase 3 — Templates + storyboard editável
Regra de três e quadro-gelo ANIM-23 como templates; lista de cenas do storyboard clicável (pular pra cena), legendas editáveis, variáveis por template.
**Pronto quando:** produzir uma variante nova de cada template só trocando variáveis/textos, sem tocar em código.

### Fase 4 — Orquestrador, gates e fila
Etapas com gates na UI, cap de 5 projetos + fila única valendo pro modo, Modo IA operando por comandos internos (criar projeto do template, aprovar gate, exportar).
**Pronto quando:** um vídeo novo atravessar roteiro→storyboard→preview→QA→export só pela UI/Modo IA, com gates registrados.

### Fase 5 — muse-kit + QA automático
Pacote de 36 GLB instalável sob demanda, seletor de modelos com escala do catálogo, auditoria de câmera/sobreposição e contact sheet na etapa QA.
**Pronto quando:** cena com GLB do muse-kit renderizar no PC dele sem caixa branca de collider e QA barrar cena com câmera parada/sobreposição plantada de propósito.

## Riscos e limites honestos

- **Render no PC dele vs VM:** na VM (GPU software) 60s levam dezenas de minutos com `--workers 1`. No PC do Juliano o WebView usa GPU de verdade — deve ser bem mais rápido, mas **só a Fase 2 mede isso**; não prometo tempo antes de medir na máquina dele (1366×768, hardware modesto).
- **Captura de frame do WebView:** é o ponto técnico mais sensível. Se a captura via Tauri/WebView2 não der frame exato 1080×1920 determinístico, plano B é render headless empacotado (Chromium) — mais pesado. Fase 1/2 existem pra provar isso cedo, antes do resto.
- **muse-kit 26 MB:** fora do instalador, download opcional. Só 3 dos 36 GLB têm animação embutida; resto é estático (mexe a câmera/objeto, não o modelo).
- **GLB sem Draco/KTX2/morph:** loader próprio não lê compressão; exportar do Blender sem compressão, como hoje.
- **Lip sync é visema** (troca de formato de boca), não fonema a fonema. Não vender como lip sync real.
- **Personagem 2D cutout** continua com os limites conhecidos: gesto contido, mão métrica, QA quadro a quadro obrigatório — a mesa v1 provou que contact sheet sozinha não basta.
- **Updaters/bugs atuais do Nova** (latest.json 403, transcrição local, export só em foreground) não são resolvidos por esta integração; o modo novo nasce sem depender deles, mas release continua precisando do fluxo atual.
- **Duas fontes de verdade durante a transição:** até a Fase 3, template corrigido na VM precisa ser recopiado pro Nova. Depois, o Nova vira a casa e o Gravitu da VM vira laboratório.

## Decisão para aprovar a Fase 1

Aprovar o mockup (tela do modo Gravitu no Nova) e autorizar a Fase 1: motor + template porcentagem com preview vivo e variáveis no Nova, **sem push/release** até ele ver rodando no PC dele. Se o mockup estiver no caminho errado (layout, nome do modo, ordem das fases), corrigir agora é barato; depois da Fase 2, caro.
