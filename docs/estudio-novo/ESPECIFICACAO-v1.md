# ESPECIFICAÇÃO v1 — Motor universal de animação com IA

Data: 2026-12-29 · Status: **especificação revisada — Juliano + Claude + Antigravity. Nenhum código do estúdio novo ainda.**
Substitui a v0 (`ESPECIFICACAO-v0.md`) incorporando as revisões dos dois
(`revisoes-claude-antigravity.md`) e a correção de escopo do Juliano abaixo.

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
- **Motor de cena unificado** em JS/TS no WebView: Canvas2D + Three.js
  sobre **uma única fonte de verdade** (`storyboard + variables +
  keyframes`). Função pura `getTransform(elementId, frame)` combina
  variável base + keyframes manuais/IA + interpolação; toda camada
  (3D, 2D, tipografia, HUD) consulta essa função. Código gerado por IA
  com posição hardcoded fora dela é barrado no QA/linter. GSAP/DOM/Web
  Animations não são fontes de estado da cena.
- **Render offscreen, sem captura de janela** — decisão dos dois
  revisores: canvas interno na resolução do projeto (ex.: 1080×1920),
  loop determinístico `__seek(frame)` enviando bytes RGBA via stdin
  (`-f rawvideo`) ao FFmpeg gerenciado pelo Rust; zero PNG temporário.
  Preview na UI é o mesmo canvas escalado por CSS. Chromium headless
  via CDP só como plano B sob demanda para cena HTML/CSS complexa,
  baixado fora do instalador. Encoder `libx264 veryfast` padrão; QSV só
  após validar na máquina.
- **Spike antes de construir (Fase 0.5)**: benchmark de render no PC
  real (i5-3470, 15,9 GB, Intel HD, 1366×768 — medido pelo
  Antigravity) antes de fechar o desenho do motor. Se o spike falhar, a
  arquitetura muda — por isso ele vem primeiro.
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
- **Persistência híbrida**: pasta do projeto em JSON/MD é a fonte da
  verdade portável e legível por agentes; SQLite (`studio.db`) é índice
  operacional (fila, histórico de runs/custo, publicações/métricas,
  cache). Timing do SQLite: dia 1 (Antigravity) — custo baixo, evita
  varrer JSONs e protege estado em fechamento no meio de job.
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
   reconstrução. Orçamento de quadros analisados por vídeo é definido e
   mostrado antes de rodar (decupagem com visão custa; vídeo longo é
   analisado por trecho).
5. **Reconstrução original**: com o processo aprovado, o orquestrador
   compõe as skills de domínio (seção 6) para reconstruir a cena como
   dado editável 3D+2D — personagens, textos e marcas novos; técnica,
   ritmo e estrutura aprendidos.

O aprendizado alimenta a **biblioteca de processos/formatos**: cada cena
aprendida ou criada vira item reutilizável com MODEL_LOCK (DNA de
personagem, mundo/câmera, tipografia/HUD), rig mestre único, regras
(safe zone, paleta, proibições) e exemplos aprovados. Novo vídeo reusa
o lock; deriva é auditada no primeiro/meio/último frame de cada cena.

## 5. Módulos do estúdio

### 5.1 Biblioteca de processos, formatos e model-lock
Item reutilizável por processo aprendido/criado: breakdown, style
guide, MODEL_LOCK, skills e parâmetros que o produzem, regras,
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
(`set_var`, `upsert_keyframe`, `update_subtitle`, `shift_beat`,
`set_camera_key`, `set_light`…) aplicados localmente em <50 ms, sem
regenerar arquivo/código e sem tocar propriedade `locked`. Criação ou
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
métrica, boca/visema, props relativos à mão, MODEL_LOCK anti-deriva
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

**Runtime** (revisão Claude+Antigravity): processo filho controlado pelo
Rust; entrada `run_input.json` (projeto, estado dos gates, teto de
custo/tokens, timeout, versões de entrada); saída NDJSON estruturada
(`log`, `progress`, `cost`, `artifact`, `patch`, `gate_request`,
`error` com taxonomia). Entrada/saída tipadas (JSON Schema), efeitos
colaterais declarados, ferramentas permitidas por skill, idempotência
(mesma entrada versionada = mesmo resultado ou reexecução justificada).
Gate trava no orquestrador/Rust em `awaiting_gate` até clique humano —
skill propõe, nunca se autoaprova. Scripts determinísticos locais e
agentes de IA usam a mesma fila, UI de log e cancelamento.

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
- **Processo aprendido**: fonte de referência (não cópia), breakdown,
  style guide, MODEL_LOCK, skills+parâmetros que reconstruem, regras,
  incertezas, licenças.
- **Gate**: entidade com estado (pendente/aprovado/reprovado/reaberto),
  quem aprovou, quando, versão aprovada do artefato.
- **Skill run**: skill+versão, entrada versionada, saída, artefatos,
  log, custo/tempo, gate resultante, idempotência.
- **Patch**: tipo, alvo, valor, autor (humano/agente/skill), aplicado
  ou rejeitado pelo orquestrador, com motivo.
- **Publicação**: plataforma, conta, link, horário, capa, legenda,
  primeiro comentário, métricas.

Persistência: pasta do projeto JSON/MD como fonte (diffável, legível por
agentes, versionável em Git) + `studio.db` SQLite como índice
operacional. Um único escritor: o orquestrador.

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

## 10. Fases — v1 enxuta, motor sem teto

A v1 de implementação prova o núcleo ponta a ponta; o desenho acima é o
motor completo. Cortar escopo da v1 não limita o motor a nicho nenhum.

| Fase | Entrega | Pronto quando |
|---|---|---|
| 0 | Esta especificação v1 | Decisões da seção 12 fechadas ou com dono |
| 0.5 | **Spike de render** no PC real: canvas offscreen 1080×1920 → stdin FFmpeg vs Chromium headless | Tempo/RAM de 30–60s medidos, hash de frames e tolerância definidos; arquitetura de render fechada |
| A | Shell + motor unificado + 1 cena/template qualquer + preview com variáveis + export local + QA básico | Um vídeo ponta a ponta no PC do Juliano; mudar variável e ver reagir; MP4 confere ffprobe/hash |
| B | Storyboard completo + preview inteligente (`locked`, patches) | Arrastar elemento, exportar onde soltou; IA não sobrescreve ajuste travado |
| C | Orquestrador + runtime de skills + Modo IA por patches + gates | Vídeo atravessa roteiro→QA→export pela UI/Modo IA, log e custo por skill |
| D | **Aprendizado de cena**: ingestão local, decupagem frame a frame, biblioteca de processos/model-lock, reconstrução original | Vídeo de referência de ~45s vira processo editável 3D+2D e vídeo original no mesmo processo, QA verde |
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
6. ❓ Resultado do spike da Fase 0.5 fecha render e orçamento 3D.
7. ❓ Provedores de modelo: termos comerciais, retenção, custo por
   quadro de decupagem.

Fechadas nesta v1 pelas revisões: render offscreen sem captura de
janela; spike antes de construir; `locked` por propriedade; patches
tipados; contrato de runtime de skill com gates no orquestrador;
persistência híbrida JSON+SQLite; tempo em frames inteiros; template ×
instância; gate como entidade; QA determinístico cedo; gate de
qualidade/conteúdo genérico; ferramentas externas como adaptadores sob
demanda; escopo de implementação enxuto sem limitar o motor.

---

## O que mudou da v0 para a v1

1. **Escopo corrigido pelo Juliano**: de “estúdio de vídeos educativos”
   para **motor universal de animação** — qualquer tema, cena 3D+2D,
   aprendizado de processo frame a frame como capacidade central.
2. **Catálogo de skills por domínio** (seção 6): decupagem, câmera,
   modelagem, luz/materiais, desenho/rig, acting, partículas,
   tipografia, áudio, roteiro, busca de assets com licença, QA/render —
   extensível, composto pelo orquestrador por cena.
3. **Revisões incorporadas**: render offscreen, spike Fase 0.5, ajuste
   manual `locked`, patches tipados, contrato de runtime NDJSON,
   persistência híbrida, modelo de dados fechado (frames inteiros,
   template×instância, gate-entidade), QA cedo e gate de qualidade/
   conteúdo para qualquer domínio.
4. **Fases reagrupadas** (0.5/A–F): v1 de implementação enxuta provando
   o núcleo, aprendizado de cena como Fase D nomeada, volume como meta
   de uso e não de arquitetura.
5. **Referências corrigidas**: a v0 citava seções inexistentes (13/14/
   9/7.6); a v1 é autoconsistente nas seções 1–12.
