# Editar como IA

Modo do editor de vídeo em que uma IA edita a timeline escrevendo texto
(JSON), em tempo real, sem cliques. O usuário liga o modo no botão **IA** da
rail de ferramentas do editor; enquanto ligado, o Nova vigia um arquivo de
operações e aplica cada mudança na hora, na tela dele.

## Arquivos

Na pasta do projeto (`app_data/ttk/projects/<projectId>/`; no Windows,
`%APPDATA%\com.julianosouza.novagenerator\ttk\projects\<projectId>\`):

| Arquivo | Quem escreve | Quem lê | Para quê |
|---|---|---|---|
| `ai-edit.json` | IA | Nova | Operações a aplicar |
| `ai-edit-state.json` | Nova | IA | Resumo atual da timeline (textos, clipes, elementos, playhead) |

O painel do modo IA mostra os dois caminhos exatos. Ao ligar, o conteúdo que
já estiver no `ai-edit.json` **não** é reaplicado (baseline); só mudanças
posteriores geram aplicação. Escreva o arquivo de forma atômica (temporário +
rename) ou de uma vez só — escritas parciais/vazias são ignoradas e a próxima
leitura completa é aplicada. Limite: 5 MB por arquivo.

**Nova reativo (23/12/2026):** cada comando reflete na interface em tempo
real, sem F5. Listener registrado antes do watcher + polling de segurança
do arquivo a cada 1,5s (dedupe por conteúdo); quem aplica emite atividade
interna e as telas abertas (projetos, projeto/mídia, editor de cues,
editor ttk) recarregam o que a ação tocou. Status do painel mostra
"Aplicando…" e o horário da última aplicação.

## Formato das operações

```json
{ "version": "1.0", "ops": [ /* operações em ordem */ ] }
```

Escopo: **camadas de texto, clipes de mídia, elementos animados,
keyframes com easing, efeitos empilháveis, shape layers vetoriais com
trim paths, fundo animado, null objects + parenting, pré-composições,
expressões, color grading e montagem de novelinha
(`assemble_novelinha`)** da timeline. Legendas nunca
são criadas/removidas diretamente por este modo — a única exceção é o
`assemble_novelinha`, que cria as legendas das falas já ligadas ao clipe;
as legendas de um clipe
movido/aparado acompanham o clipe, como no arrastar manual, e remover um
clipe remove as legendas dele. IDs são estáveis: se a IA manda `id`, ele é
respeitado; `add_text`/`add_element` com id existente viram update e
`add_media` de um asset
que já tem clipe reposiciona/apara esse clipe (reenvio idempotente). Erros
(JSON inválido, id/asset inexistente, op desconhecida) aparecem no painel do
modo e não derrubam o editor; as ops válidas do mesmo arquivo são aplicadas.

### `add_text`

Cria (ou atualiza, se o id já existir) uma camada de texto.

```json
{
  "op": "add_text",
  "id": "take-picture",
  "text": "TAKE A *PICTURE*",
  "startMs": 8100,
  "durationMs": 1600,
  "x": 50, "y": 72,
  "fontSize": 84,
  "color": "#ffffff",
  "accent": "#B8F34A",
  "preset": "pop"
}
```

Campos opcionais: `id` (gerado se ausente), `endMs` (alternativa a
`durationMs`), `icon`, `fontFamily`, `fontWeight`, `textAlign`
(`left|center|right`), `entranceDurationMs`, `sound`
(`pop|whoosh|impact|click|none`), `visible`. `preset`:
`none|pop|slide|zoom|typewriter|impact|composition` (animadores por
palavra/letra abaixo). `preset: "none"` é texto **estático**, sem animação
de entrada: aparece pronto no primeiro frame (`entranceDurationMs: 0`,
aceito em `add_text`/`update`; omitido com `none` vira 0). Use em karaoke
palavra a palavra (dezenas de camadas com destaque acumulado): slide/pop a
cada palavra pisca e dificulta a leitura. Tempos em ms absolutos na
timeline; `x`/`y` em % (0–100). Asteriscos em volta de uma palavra destacam
na cor `accent`, como no resto do editor.

### `update`

Patch parcial por id (campos soltos ou dentro de `patch`):

```json
{ "op": "update", "id": "take-picture", "patch": { "startMs": 8300, "fontSize": 96 } }
```

### `remove` / `clear_texts`

```json
{ "op": "remove", "id": "take-picture" }
{ "op": "clear_texts" }
```

`clear_texts` remove todas as camadas de texto (legendas ficam).

### `import_scene_spec`

Importa um Scene Spec 1.0 embutido, reutilizando a conversão existente.
`startOffsetMs` de cada bloco é o tempo absoluto (playhead 0) e o `id` do
bloco é preservado, então dá para `update`/`remove` depois pelo mesmo id.

```json
{ "op": "import_scene_spec", "spec": { "version": "1.0", "scenes": [ /* ... */ ] } }
```

Exemplo completo e pronto (Projeto Take, 21 blocos):
[`docs/examples/ai-edit-take.json`](examples/ai-edit-take.json) — basta
copiar o conteúdo para o `ai-edit.json` do projeto com o modo ligado.

### `move_clip` / `trim_clip` / `set_clip`

Movem/ajustam um clipe existente, identificado por `id` (de
`ai-edit-state.json`) ou por `assetName` (nome do arquivo na biblioteca,
com ou sem extensão, maiúsculas ignoradas; se o asset tiver mais de um
clipe, o `id` é obrigatório). `set_clip` combina os dois num op só.

```json
{ "op": "move_clip", "assetName": "cena-02-banho.jpg", "timelineStartMs": 11400 }
{ "op": "trim_clip", "assetName": "cena-02-banho", "sourceStartMs": 0, "durationMs": 2600 }
{ "op": "set_clip", "id": "…", "timelineStartMs": 0, "sourceStartMs": 0, "durationMs": 9800 }
```

Campos: `timelineStartMs` (posição na timeline), `sourceStartMs` /
`sourceEndMs` (trecho da fonte) ou `durationMs` (alternativa a
`sourceEndMs`: `sourceStartMs + durationMs`), `volume` (0–100), `muted`.
Para **imagem**, a duração exibida é `sourceEndMs - sourceStartMs` e pode
passar dos 5 s padrão (teto de 10 min, como no trim manual). Para
vídeo/áudio, o fim é limitado à duração conhecida da fonte.

### `remove_clip`

```json
{ "op": "remove_clip", "assetName": "cena-02-banho.jpg" }
```

### `add_media`

Adiciona um clipe à timeline. Com `path` (caminho absoluto no PC do
usuário), o arquivo é importado para a biblioteca pelo backend existente
antes de aplicar as ops; com `assetName`/`assetId`, usa um asset que já
está na biblioteca. Se o asset já tiver um clipe, ele é reposicionado/
aparado em vez de duplicado.

```json
{ "op": "add_media", "path": "C:\\Users\\jsouz\\Desktop\\projeto-take\\cena-05-sentar.jpg", "timelineStartMs": 9800, "durationMs": 1600 }
{ "op": "add_media", "assetName": "narracao-completa.mp3", "timelineStartMs": 0 }
```

Campos opcionais: `id` do clipe, `timelineStartMs` (padrão: fim dos clipes
visuais; 0 para áudio), `sourceStartMs`, `sourceEndMs`/`durationMs`
(padrão: duração do asset; 5 s para imagem), `volume`, `muted`.

Exemplo pronto (alinhamento das cenas do Projeto Take à narração):
[`docs/examples/ai-edit-take-clips.json`](examples/ai-edit-take-clips.json).

### `assemble_novelinha` — novelinhas de trechos curtos

Monta uma mini-novela vertical a partir de trechos **curtos gerados fora
do Nova** e juntados aqui, com legendas/textos nascendo no Nova. Motivo:
em clipe longo o gerador troca fisionomia/tamanho/cor do cabelo do
personagem e põe a fala na boca de outro. As regras que seguram a
consistência:

- **Máximo 20 s por trecho** (erro acima disso); **prefira 5–10 s**
  (warning acima de 10 s).
- **Um único falante por trecho** (`speakerId` + `dialogue` exato). Quem
  mais estiver em cena fica de boca fechada — isso vai travado no prompt
  de geração de cada cena (`buildNovelinhaScenePrompt`, em
  `apps/desktop/src/features/novelinhas/model.ts`), que o agente usa para
  gerar o trecho fora do Nova.
- **Character bible completa** por personagem: `appearance` (rosto,
  cabelo, tamanho), `wardrobe` (roupa fixa), `voice`, `color` e imagem de
  referência (`referenceAssetName`/`referencePath`). Faltando item, a
  montagem avisa (warning), porque é a bible + referência que seguram a
  identidade entre trechos.
- **Fora do Nova gera-se só o vídeo** (9:16, sem texto/legenda/logo na
  imagem). Legendas, hook e end card são criados na montagem: legenda
  estática (`preset: "none"`) na safe area do TikTok (x 43,5, largura
  75%, y 78), com `*Nome:* fala` e a cor do personagem como destaque,
  ligada ao clipe por `sourceClipId`.

```json
{
  "version": "1.0",
  "ops": [
    {
      "op": "assemble_novelinha",
      "replace": true,
      "plan": {
        "id": "ep1",
        "title": "A Laranja Ciumenta",
        "episode": 1,
        "hookText": "Ela viu TUDO",
        "endCardText": "Continua…",
        "characters": [
          {
            "id": "laranja",
            "name": "Laranja",
            "appearance": "laranja redonda e baixinha, olhos grandes castanhos, cabelo castanho curto com franja",
            "wardrobe": "vestido verde de bolinhas brancas",
            "voice": "voz feminina jovem, aguda e dramática",
            "color": "#ff8a1e",
            "referencePath": "C:\\refs\\laranja.png"
          },
          {
            "id": "limao",
            "name": "Limão",
            "appearance": "limão oval e alto, olhos verdes, cabelo preto espetado",
            "wardrobe": "camiseta azul-marinho",
            "voice": "voz masculina grave e calma",
            "color": "#b8f34a",
            "referenceAssetName": "limao-ref.png"
          }
        ],
        "scenes": [
          {
            "id": "abertura",
            "path": "C:\\novelinha\\cena-01.mp4",
            "durationMs": 6000,
            "speakerId": "laranja",
            "characterIds": ["laranja", "limao"],
            "dialogue": "Limão, você estava com a Melancia de novo?!",
            "setting": "cozinha ensolarada",
            "camera": "plano médio fixo",
            "emotion": "ciúme"
          },
          {
            "id": "defesa",
            "assetName": "cena-02.mp4",
            "sourceStartMs": 1000,
            "sourceEndMs": 8000,
            "speakerId": "limao",
            "characterIds": ["laranja", "limao"],
            "dialogue": "Eu só fui comprar açúcar, amor."
          },
          {
            "id": "gancho",
            "assetName": "cena-03.mp4",
            "durationMs": 5000,
            "speakerId": "laranja",
            "dialogue": "Então explica esse batom na sua casca!"
          }
        ]
      }
    }
  ]
}
```

Campos do plano: `id` (slug do episódio; vira o namespace dos ids
`novelinha-<id>-clip-<cena>` etc.), `title`, `episode` (opcional),
`characters` (a bible), `scenes`, `hookText`/`endCardText` opcionais
(textos sobre o 1º/último trecho; `hookDurationMs`/`endCardDurationMs`
ajustam a duração, padrão 2,5 s), `startMs` opcional. O plano pode vir em
`plan` ou nos campos da própria op. Por cena: `id`, asset por `path`
(pré-importado como no `add_media`), `assetName` ou `assetId`; duração
por `sourceStartMs`+`sourceEndMs` (trim da fonte) ou `durationMs` (sem
nenhum, usa a duração do asset); `speakerId`, `characterIds` (ausente =
só o falante), `dialogue`, e opcionais `emotion`/`action`/`camera`/
`setting` (entram no prompt de geração). Cena sem `speakerId` é cena
muda/de reação (sem legenda).

Validação: erro (nada aplica, nem parcialmente) para trecho > 20 s,
falante ausente/desconhecido ou fora de `characterIds`, personagem
desconhecido, `dialogue` vazio com falante (ou diálogo sem falante),
asset ausente/não importado, trim além da duração do asset. Warning
(aplica e avisa no painel, prefixo `aviso`) para trecho > 10 s, bible
incompleta, diálogo rápido demais para a duração (≈2,5 palavras/s) e
mais de 3 personagens em cena. Asset nunca é inventado: sem o trecho na
biblioteca, a op falha com o nome do que faltou.

`replace` (padrão **`true`**): substitui toda a montagem novelinha
anterior (clipes/textos/legendas com id prefixado `novelinha-` — prefixo
reservado) **preservando o trabalho manual não-novelinha**, e começa
após o fim dos clipes visuais manuais que ficarem (0 num projeto vazio).
Reenviar o mesmo arquivo é idempotente: ids estáveis, nada duplica.
`replace: false`: mantém as outras novelinhas e só atualiza os ids deste
plano — um `plan.id` novo é um episódio novo, anexado após o fim visual;
reenviar o mesmo plano também não duplica. `startMs` explícito (na op ou
no plano) manda no início nos dois modos.

### `apply_editor_style` (painel de estilos)

Mesmo pacote do painel **Modelos → Painel de estilos** (estilo →
identidade → criar): monta fundo/títulos/@/CTA/progresso marcados
(`editorPanelStyleId`) na duração do vídeo. Reaplicar substitui só o
pacote anterior do painel; trabalho manual fica. A legenda karaokê é
ligada pelo botão do painel (identidade recolore as legendas); via op,
o pacote visual é o mesmo.

```json
{ "op": "apply_editor_style", "style": "reels-premium", "identity": { "handle": "@ihub_english", "cta": "Salva e segue pra mais", "primary": "#ffffff", "accent": "#ff8a1e", "background": "#0b1425", "speed": "normal", "karaoke": true } }
```

`style`: `reels-premium|motion-2d|tela-dividida|legenda-elementos|referencia`
(`referencia` aceita `identity.reference` com a descrição do visual).
`speed`: `calma|normal|rapida`. `totalMs` opcional sobrescreve a duração
detectada da timeline.

### `apply_anim_2_5d` / `sync_onsets` / `redo_scene_2_5d` (painel Animação 2.5D)

Mesmo painel **Modelos → Animação 2.5D** (mockup aprovado 26/12/2026):
marca os elementos com profundidade z + câmera virtual (dolly/pan/
órbita/parallax); preview DOM e export HyperFrames usam a mesma
fórmula. Presets do catálogo: `anim-01` Pausa do Guia, `anim-06`
Motion da Palavra, `anim-07` Narração Manda, `anim-08` 3D Cena a
Cena, `anim-09` E Se Narrado. `camera` opcional sobrescreve a do
preset (`dolly|panX|panY|orbit` -1..1, `parallax` 0..2); `depths`
opcional mapeia id do elemento → z (-3 fundo .. 3 primeiro plano).

```json
{ "op": "apply_anim_2_5d", "preset": "anim-09", "camera": { "dolly": 0.5, "panY": -0.35, "orbit": 0.4, "parallax": 1.2 } }
{ "op": "sync_onsets" }
{ "op": "redo_scene_2_5d", "preset": "anim-09", "startMs": 8000, "endMs": 18000 }
```

`sync_onsets`: elemento que entra até 1,2s antes do onset da fala
(palavras alinhadas da legenda) é empurrado pro onset exato — card
nunca entrega a resposta antes da narração citar (ANIM-07).
`redo_scene_2_5d`: reaplica o preset só nos elementos que começam
em `[startMs, endMs)` — refazer só a cena ruim, resto intacto.

### `apply_depth_2_5d` (Imagem única depth, fase 1 manual)

Displacement por mapa de profundidade num overlay de imagem (foto
única de produto/cena), mesmo shader WebGL no mini-preview do painel
e no export HyperFrames. Sem modelo/download. Convenção: branco =
perto, preto = longe. `depth.mapKind`: `gradient` (perto embaixo),
`silhouette` (alfa da imagem), `asset` (+ `mapAssetId`, mapa cinza
importado), `painted` (+ `paintedMap` PNG data URL do painel).
`intensityPx` 0..40 (seguro 10–24), `path`
`lateral|rise|orbit|loop`, `zoom` 1..1.15, `smoothing` 0..1,
`invert` bool. Alvo: `overlayId` ou `assetId`; sem alvo, todos os
overlays. `startMs` opcional move o início (sincronia com onset,
duração preservada). `"depth": null` remove.

```json
{ "op": "apply_depth_2_5d", "assetId": "<id>", "depth": { "mapKind": "gradient", "intensityPx": 16, "path": "lateral", "zoom": 1.06, "smoothing": 0.35, "invert": false } }
{ "op": "apply_depth_2_5d", "overlayId": "<id>", "depth": null }
```

### `apply_rig` (personagem por programação, troca de assets)

Rig Rafa/Sam gerado por código (biblioteca de assets SVG 520×980:
cabeça, olhos, sobrancelhas, bocas/visemas, braços por pose, pernas
por pose/ciclo de caminhada de 8 quadros, torso; Sam + bloco/caneta).
Animar = trocar o asset em tempo de render; preview DOM, painel e
export HyperFrames usam a mesma `rigPoseAt(tag, relMs)`. Sem alvo
(`overlayId`/`assetId`), cria overlay novo do personagem
(`assetId: ""`, sem arquivo). `startMs`/`endMs`/`x`/`y`/`width`/
`height` posicionam. `"rig": null` remove.

`rig.character`: `rafa|sam`. `rig.blink`: piscada automática.
`rig.cues[]` (tempos relativos ao overlay): `startMs`, `endMs`,
`action` (`idle|andar|falar|acenar|escrever|pular|comemorar`),
`eyes` (`centro|direita|esquerda|cima|baixo|piscada|arregalado|feliz|preocupado`),
`brows` (`neutra|levantada|preocupada|feliz|triste`),
`mouth` (`fechada|sorriso|sorrisao|aberta_pequena|aberta_grande|o|e|preocupada|reta`),
`armEsq`/`armDir` (`baixo|bolso|aceno_a|aceno_b|aponta|joinha|cocar|encolhe|comemora|segura|escreve_a|escreve_b|balanco_a|balanco_b|pensando`;
`joinha` = mão "beleza" com polegar lateral grosso),
`legs` (`parado|passo_e|passo_d|anda_1..anda_8|pulo|cruza`),
`speakAmps` (amplitudes 0..1 por ~90ms p/ lip-sync medido do áudio
na ação `falar`; sem amps, padrão determinístico de visemas).

```json
{ "op": "apply_rig", "startMs": 0, "x": 32, "y": 60, "rig": { "character": "rafa", "blink": true, "cues": [
  { "startMs": 0, "endMs": 1800, "action": "andar", "eyes": "direita" },
  { "startMs": 1800, "endMs": 5200, "action": "falar", "brows": "preocupada", "armDir": "cocar" },
  { "startMs": 5200, "endMs": 6400, "armDir": "joinha", "mouth": "sorrisao", "eyes": "feliz" } ] } }
{ "op": "apply_rig", "overlayId": "<id>", "rig": null }
```

### `apply_youtube_lesson` (aula longa YouTube 16:9)

Projeto do tipo `youtube_lesson` (criar na tela inicial ou via
`create_project` com `"projectType": "youtube_lesson"`) abre o MESMO
editor do TTK Media com canvas **1920×1080**: preview, safe area,
legenda padrão, trim de YouTube em 16:9 e export HyperFrames no mesmo
formato (preview = export). O motor TTK/FFmpeg continua só vertical —
na aula longa sem HyperFrames baixado, o export para e avisa em vez de
entregar 9:16 errado.

A op monta os cards horizontais da aula (marcados `yt-lesson-*`;
reaplicar substitui só os marcados, sem tocar legendas/textos manuais):
título de capítulo no topo (3,5s), explicação/exemplo na parte baixa,
shadowing com "REPETE COMIGO", prática "SUA VEZ" e CTA no centro.
Capítulos fora das regras do YouTube (primeiro em 00:00, 3+, 10s entre
eles) geram aviso no status, mas os cards entram.

`chapters[]`: `startMs` ou `startSec`, `title`. `blocks[]`: `kind`
(`explanation|example|shadowing|practice|cta`), `startMs`/`startSec`,
`endMs`/`endSec`, `text` (`*palavra*` = destaque). O estado publicado
(`ai-edit-state.json`) traz `format` e, na aula longa,
`lessonChapters` + `lessonChaptersText` pronto pra descrição.

```json
{ "op": "apply_youtube_lesson",
  "chapters": [
    { "startMs": 0, "title": "Intro" },
    { "startSec": 42, "title": "A cena" },
    { "startSec": 95, "title": "Vocabulário e registro" } ],
  "blocks": [
    { "kind": "explanation", "startSec": 100, "endSec": 115, "text": "*much obliged* = thank you formal" },
    { "kind": "example", "startSec": 116, "endSec": 124, "text": "Much obliged for your help." },
    { "kind": "shadowing", "startSec": 125, "endSec": 133, "text": "much obliged" },
    { "kind": "cta", "startSec": 600, "endSec": 615, "text": "Pratique esta cena no iHub English" } ] }
```

### `add_element` / `update_element`

Elementos animados são a coleção própria do editor (título animado, faixa
de destaque, forma, barra de progresso) — não são camadas de texto, então
`clear_texts` não os alcança. `add_element` cria com os defaults do editor
para o `kind` (texto, posição e entrada padrão) e a op sobrescreve o que
mandar; com `id` já existente, vira update.

```json
{ "op": "add_element", "id": "titulo-take", "kind": "title", "text": "TAKE: uma palavra, *muitos* significados", "startMs": 0, "durationMs": 3000, "x": 50, "y": 30, "fontSize": 96, "color": "#111111", "accentColor": "#65a30d", "entrance": "pop" }
{ "op": "update_element", "id": "titulo-take", "patch": { "y": 24, "visible": false } }
```

`kind`: `title|lower-third|shape|progress-bar|null|background` (objeto nulo, ver parenting abaixo; fundo animado, ver seção própria abaixo). Campos opcionais: `id`
(gerado se ausente), `text` (`*palavra*` = destaque em `accentColor`),
`startMs`, `endMs`/`durationMs`, `x`/`y` (% do canvas 1080×1920, centro do
elemento), `width`/`height`/`fontSize` (px do canvas), `color`,
`accentColor` (alias `accent`), `backgroundColor` (faixa/barra), `opacity`
(0–1), `shape` (`rounded-rect|circle|line|arrow|underline`, p/ `shape`),
`vector` (shape layer vetorial + trim paths, ver abaixo), `background` (fundo animado, ver abaixo), `entrance`
(`none|fade|slide-left|slide-up|pop`), `entranceDurationMs`,
`progressPosition` (`top|bottom`, p/ `progress-bar`), `glowEnabled`,
`glowColor`, `glowRadius`, `glowIntensity`, `glowPulse`, `visible`,
`scale`/`rotation` (transform base, só p/ `null`; `text` do nulo é o nome
dele).
Valores fora da faixa são clampados como na persistência (ex.: `fontSize`
18–180, cores `#rrggbb`).

### Shape layers vetoriais + Trim Paths (`vector`)

Um elemento `kind: "shape"` com o campo `vector` vira uma **forma
vetorial desenhável** estilo After Effects: em vez da forma sólida, um
traço que pode se **desenhar no tempo** (Trim Paths). Sem `vector`, a
forma legada continua exatamente como antes. `vector: null` num
`update_element` desliga e volta para a forma sólida; um objeto parcial
**mescla** com o `vector` atual (update) e completa com os defaults
(add). No editor, a seção **Traço e trim paths** das propriedades faz o
mesmo, e o botão **Sublinhado animado** cria um pronto.

Formas (`shape`): `line` (reta; seta opcional com `arrowHead`),
`underline` (sublinhado com leve curva para baixo), `circle` (elipse se
`width != height`), `rounded-rect` (cantos `cornerRadius`) e `arrow`
(com `vector`, vira linha + ponta de seta). `width`/`height` são a caixa
do desenho **incluindo** o traço; `x`/`y` são o centro, como nos outros
elementos. Use `entrance: "none"` — quem anima é o trim.

Campos de `vector` (todos opcionais):

- `strokeColor` (`#rrggbb`), `strokeWidth` (px do canvas, 1–120)
- `fillEnabled`, `fillColor`, `fillOpacity` (0–1) — preenchimento, só
  `circle`/`rounded-rect`; é independente do trim (aparece inteiro,
  como no After Effects)
- `cornerRadius` (px, `rounded-rect`), `curve` (px de flecha da curva
  no meio, `underline`; 0 = reto)
- `arrowHead`, `arrowHeadSize` (px) — ponta de seta na borda dianteira
  do trecho visível, só formas abertas (`line`/`underline`/`arrow`)
- `roundCap` (ponta do traço arredondada, default `true`)
- `direction`: `forward` (esquerda→direita; formas fechadas em sentido
  horário a partir do topo) ou `reverse` (da outra ponta)
- `trimStart`/`trimEnd` (0–1): trecho visível do comprimento do caminho
- `trimFromStart`/`trimFromEnd` (0–1), `trimDelayMs`, `trimDurationMs`,
  `trimEasing`: com `trimDurationMs > 0`, o trim anima de *from* até
  `trimStart`/`trimEnd` ao longo da duração (após o atraso), tempos
  **relativos ao `startMs`** do elemento. O padrão from 0/0 → 0/1 é o
  desenho clássico 0→100%. `trimDurationMs: 0` = trim estático.
  `trimEasing`: `linear|easeIn|easeOut|easeInOut|easeOutExpo|easeOutBack`
  (as curvas dos keyframes). Não há wrap: `trimStart <= trimEnd` sempre.

Exemplos aplicados ao Take (sublinhado verde desenhando sob
TAKE A PICTURE, círculo trim ao redor do ícone, seta apontando para ele
— ajuste tempos/posições à cena): arquivo pronto em
[`docs/examples/ai-edit-take-trim-paths.json`](examples/ai-edit-take-trim-paths.json).

```json
{ "op": "add_element", "id": "sublinhado-take", "kind": "shape", "shape": "underline", "startMs": 8100, "durationMs": 3000, "x": 50, "y": 78, "width": 760, "height": 64, "entrance": "none", "vector": { "strokeColor": "#65a30d", "strokeWidth": 12, "curve": 16, "trimDurationMs": 700, "trimEasing": "easeOut" } }
{ "op": "add_element", "id": "circulo-icone", "kind": "shape", "shape": "circle", "startMs": 8400, "durationMs": 2700, "x": 50, "y": 42, "width": 340, "height": 340, "entrance": "none", "vector": { "strokeColor": "#ffd23f", "strokeWidth": 10, "trimDurationMs": 900, "trimEasing": "easeInOut" } }
{ "op": "add_element", "id": "seta-icone", "kind": "shape", "shape": "line", "startMs": 8700, "durationMs": 2400, "x": 74, "y": 42, "width": 340, "height": 120, "entrance": "none", "vector": { "strokeColor": "#ffffff", "strokeWidth": 10, "arrowHead": true, "arrowHeadSize": 48, "direction": "reverse", "trimDurationMs": 500, "trimEasing": "easeOut" } }
```

Preview (SVG com dash de trim) e exportação FFmpeg (máscara `geq` com
distância ao caminho + janela de trim em função do tempo) usam a mesma
geometria; glow, efeitos, entrada e keyframes compõem por cima como nos
outros elementos. Divergências pequenas e documentadas: na elipse o
export parametriza o trim pelo ângulo (exato no círculo), no sublinhado
mede o arco proporcional a X, e a ponta arredondada do export segue a
curvatura do caminho. No export, o desenho animado custa `geq` por
pixel só durante `trimDelayMs + trimDurationMs` — mantenha a caixa
justa ao redor do desenho (nada de caixa gigante para um traço fino).

### Fundo animado (`kind: "background"`)

Um elemento `kind: "background"` é uma camada de fundo animado em tela
cheia por padrão (1080×1920, vídeo inteiro): **partículas** subindo,
**gradiente vivo** girando devagar ou **grade em movimento**. É uma
camada como as outras — a **ordem na lista de elementos manda no
z-order**: mande o fundo **primeiro** (antes dos títulos/formas que
ficam por cima). Textos, imagens e clipes vivem abaixo da pilha de
elementos, então um gradiente opaco cobre camadas de texto: para
"gradiente escuro atrás do TAKE", crie o TAKE como elemento `title`
depois do fundo, ou use `gradientOpacity` parcial. Partículas e grade
têm base transparente por padrão (`baseOpacity: 0`), então funcionam
sobre o quadro branco sem esconder nada. No editor, o botão **Fundo
animado** cria um já primeiro na lista e a seção **Fundo animado** das
propriedades edita a variante/parâmetros.

O campo `background` é um objeto parcial que **mescla** com o atual
(update) e completa com os padrões (add); `background: null` reseta
para a spec padrão. Campos (todos opcionais):

- `variant`: `particles|gradient|grid`
- `baseColor` (`#rrggbb`), `baseOpacity` (0–1) — cor sólida atrás do
  efeito; 0 = transparente (mostra o clipe/quadro atrás)
- Partículas: `particleCount` (0–300 no preview; **o export usa no
  máximo 120** — custo do FFmpeg), `particleSize` (raio em px, 1–40),
  `particleColor`, `particleOpacity` (0–1), `particleSpeed` (subida
  em px/s, 0–400), `particleSpread` (dispersão 0–1: variação de
  tamanho/velocidade/opacidade/deriva lateral), `seed` (inteiro;
  mesma semente = mesmas partículas no preview e no MP4 — tudo é
  função determinística do tempo, scrub bate com o export)
- Gradiente: `gradientColors` (2–3 cores `#rrggbb`, paradas
  igualmente espaçadas), `gradientAngle` (graus no padrão CSS:
  0 = cima, 90 = direita), `gradientSpeed` (giro do ângulo em
  graus/s, pode ser negativo; lento = 2–6), `gradientOpacity` (0–1)
- Grade: `gridSpacing` (px entre linhas, 24–400), `gridColor`,
  `gridOpacity` (0–1), `gridThickness` (px, 1–12), `gridSpeed`
  (px/s), `gridDirection` (graus de tela: 0 = direita, 90 = baixo,
  270 = cima)

Exemplo aplicado ao Take (partículas verde-limão suaves subindo sobre
o quadro branco, o vídeo inteiro — ajuste `durationMs` ao projeto):
arquivo pronto em
[`docs/examples/ai-edit-take-background.json`](examples/ai-edit-take-background.json).
Alternativa de cena escura: troque a variante por gradiente atrás de
um título.

```json
{ "op": "add_element", "id": "fundo-take", "kind": "background", "startMs": 0, "durationMs": 39000, "entrance": "fade", "entranceDurationMs": 800, "background": { "variant": "particles", "particleCount": 45, "particleSize": 7, "particleColor": "#84cc16", "particleOpacity": 0.35, "particleSpeed": 55, "particleSpread": 0.7, "seed": 7, "baseOpacity": 0 } }
{ "op": "update_element", "id": "fundo-take", "patch": { "background": { "variant": "gradient", "gradientColors": ["#0b1026", "#3b0764", "#0f766e"], "gradientAngle": 135, "gradientSpeed": 4, "gradientOpacity": 1, "baseOpacity": 0 } } }
{ "op": "add_element", "id": "titulo-take", "kind": "title", "text": "TAKE", "startMs": 0, "durationMs": 3000, "x": 50, "y": 30, "fontSize": 120, "color": "#ffffff", "entrance": "pop" }
```

Preview (canvas função do playhead) e exportação FFmpeg usam as
mesmas fórmulas (partículas: um overlay por disco com posição em
função do tempo; grade: tile deslizando; gradiente: luminância em
1/4 de resolução + lutrgb). Entrada, keyframes, efeitos, expressões e
pai compõem como nos outros elementos; glow não se aplica ao fundo.
Custo no export medido em 1080×1920/30 fps: perto de tempo real
(~0,7 s por segundo de vídeo com 60 partículas, ~0,8 s/s grade,
~1,3 s/s gradiente); partículas custam proporcional à quantidade
(teto de 120 no export).

### `remove_element` / `clear_elements`

Remove por `id` **ou** por `textContains` (trecho do texto, sem distinguir
maiúsculas, acentos nem os `*` de destaque; remove **todos** os que casam).
`kind` opcional restringe o tipo. Se `id` e `textContains` vierem juntos,
os dois precisam casar.

```json
{ "op": "remove_element", "kind": "title", "textContains": "Aprenda" }
{ "op": "remove_element", "id": "titulo-take" }
{ "op": "clear_elements" }
```

Exemplo pronto (tirar o título padrão "Aprenda inglês de verdade"):
[`docs/examples/ai-edit-remove-title.json`](examples/ai-edit-remove-title.json).
`clear_elements` remove todos os elementos animados (textos, legendas e
clipes ficam).


### `set_keyframes` / `clear_keyframes`

Keyframes animam uma camada de texto ou elemento ao longo do tempo, por
cima do preset/entrada (escala e opacidade multiplicam, deslocamento soma).
`id` é o do texto **ou** do elemento; `property` é
`x|y|scale|rotation|opacity` e `keyframes` substitui a track inteira
daquela propriedade (as outras ficam).

```json
{ "op": "set_keyframes", "id": "m01", "property": "scale", "keyframes": [
  { "timeMs": 0,   "value": 0.8,  "easing": "easeOutBack" },
  { "timeMs": 350, "value": 1.05, "easing": "easeOut" },
  { "timeMs": 600, "value": 1,    "easing": "linear" }
] }
{ "op": "clear_keyframes", "id": "m01", "property": "scale" }
{ "op": "clear_keyframes", "id": "m01" }
```

- `timeMs` é **relativo ao início da camada** (mover a camada move os
  keyframes junto). Antes do primeiro/depois do último, o valor segura.
- `easing` é a curva do trecho que **sai** daquele keyframe até o próximo:
  `linear|easeIn|easeOut|easeInOut|easeOutExpo|easeOutBack` (overshoot;
  ausente = `easeOut`).
- Valores: `x`/`y` = posição absoluta em % do canvas (substituem o x/y da
  camada); `scale` = multiplicador (1 = normal); `rotation` = graus
  (positivo = horário); `opacity` = multiplicador 0–1. Valores fora da
  faixa são clampados; estrutura inválida (propriedade/easing
  desconhecidos, tempo negativo, track vazia) vira erro no painel e nada
  aplica. A barra de progresso não aceita keyframes.
- `clear_keyframes` sem `property` limpa todas as tracks da camada.
- Preview e exportação MP4 usam as mesmas curvas; no editor, a seção
  **Keyframes** das propriedades grava/lista/remove keyframes no playhead.

Exemplo aplicado ao Take (TAKE gigante com overshoot + expressão subindo):
[`docs/examples/ai-edit-take-keyframes.json`](examples/ai-edit-take-keyframes.json).

```json
{ "op": "set_keyframes", "id": "s0a", "property": "y", "keyframes": [
  { "timeMs": 0,   "value": 78, "easing": "easeOutExpo" },
  { "timeMs": 500, "value": 68, "easing": "linear" }
] }
```

### `set_effects` / `add_effect` / `clear_effects`

Efeitos empilháveis estilo After Effects, numa lista **ordenada** por
camada (a ordem é a de aplicação). `id` é o do texto, elemento, clipe de
imagem/vídeo **ou** imagem sobreposta (veja `texts`/`elements`/`clips`/
`overlays` no `ai-edit-state.json`). `set_effects` substitui a pilha
inteira, `add_effect` empilha um no fim, `clear_effects` limpa.

```json
{ "op": "set_effects", "id": "m01", "effects": [
  { "type": "glow", "color": "#65d6c0", "radius": 42, "intensity": 0.95 },
  { "type": "stroke", "width": 6, "color": "#06281f" }
] }
{ "op": "add_effect", "id": "s0a", "effect": { "type": "shadow", "dx": 0, "dy": 8, "blur": 20, "color": "#000000", "opacity": 0.5 } }
{ "op": "clear_effects", "id": "m01" }
```

Tipos e parâmetros (px = px do canvas 1080×1920; parâmetro ausente assume
o default, valor fora da faixa é clampado; no máximo 12 por camada):

- `blur` — `radius` (0–120)
- `glow` — `color` (`#rrggbb`), `radius` (0–120), `intensity` (0–1)
- `shadow` — `dx`/`dy` (−400–400), `blur` (0–120), `color`, `opacity` (0–1)
- `stroke` — contorno de texto: `width` (0–40), `color`. **Só** camada de
  texto ou elemento título; se a pilha tiver vários, vale o último ligado
  (preview/export só têm um contorno).
- `mask-rect` / `mask-ellipse` — máscara retangular ou circular/elíptica:
  `x`/`y`/`w`/`h` em **% da caixa da camada** (clipe = canvas inteiro;
  imagem/elemento = largura×altura; texto = caixa do conteúdo) e
  `feather` (0–200 px, suavização centrada na borda).
- Todo efeito aceita `enabled: false` (fica na pilha, desligado).

Legendas, barra de progresso e clipe de áudio não aceitam efeitos (erro
no painel, nada aplica — idem tipo/parâmetro inválido). O glow legado do
elemento (`glowEnabled` etc.) continua existindo e é aplicado **antes**
da pilha. No editor, a seção **Efeitos** das propriedades adiciona,
liga/desliga, reordena (↑/↓), ajusta e remove.

Preview × export: blur/glow/sombra casam por sigma (`gblur`), máscara
recorta o alfa nos dois; divergências inevitáveis: a queda do halo não é
idêntica pixel a pixel; o contorno do preview centra no glifo e o do
export desenha para fora; a caixa do texto é medida no preview e
estimada no export (máscara em texto pode deslocar alguns px); o ícone
Lucide ancorado recebe efeitos no preview, não no export.

**Emoji × export:** o ícone emoji da camada de texto (e emoji dentro do
texto/elemento) aparece no preview, mas é **omitido no MP4 exportado** —
o `drawtext` do FFmpeg usa uma única fonte, sem fallback de emoji, e o
emoji viraria caixa vazia (tofu). A omissão é limpa: sem caixa e sem
espaço sobrando, o texto não desloca. Para um ícone que apareça no
export, use ícone Lucide (viaja como PNG).

Exemplo aplicado ao Take (glow verde + contorno no TAKE gigante, sombra
suave na expressão, máscara circular com sombra numa imagem — troque o
id da imagem pelo de `overlays` no estado):
[`docs/examples/ai-edit-take-effects.json`](examples/ai-edit-take-effects.json).

```json
{ "op": "set_effects", "id": "TROCAR_PELO_ID_DA_IMAGEM", "effects": [
  { "type": "mask-ellipse", "x": 5, "y": 5, "w": 90, "h": 90, "feather": 24 },
  { "type": "shadow", "dx": 0, "dy": 12, "blur": 28, "color": "#000000", "opacity": 0.45 }
] }
```

### `set_color_grade` / `clear_color_grade`

Color grading de **clipe de vídeo/imagem ou imagem sobreposta** (`id` de
`clips`/`overlays` no `ai-edit-state.json`; texto, elemento, legenda e
clipe de áudio não aceitam). `set_color_grade` aceita `preset`, `grade`
(objeto de ajustes) ou os dois (o preset é a base, o `grade` ajusta por
cima). O patch é **parcial**: campo ausente mantém o valor atual, exceto
com `preset`, que substitui os parâmetros (mantendo a LUT). Ajuste
manual apaga o marcador de preset. `clear_color_grade` remove tudo.

```json
{ "op": "set_color_grade", "id": "clip-fundo", "preset": "quente" }
{ "op": "set_color_grade", "id": "clip-fundo", "grade": { "contrast": 12, "saturation": 10, "vignette": 18 } }
{ "op": "set_color_grade", "id": "img1", "grade": { "lutPath": "C:/LUTs/cinema.cube", "lutIntensity": 70 } }
{ "op": "clear_color_grade", "id": "clip-fundo" }
```

Presets: `vivido` (Vívido), `cinema` (Cinema), `quente` (Quente),
`frio` (Frio), `preto-e-branco` (Preto e branco; apelidos `pb`/`bw`) e
`vintage` (Vintage). Parâmetros do `grade` (valor fora da faixa é
clampado; campo desconhecido ou não numérico é erro e nada aplica):

- `brightness` (brilho), `contrast` (contraste), `saturation`
  (saturação; −100 = preto e branco) e `temperature` (temperatura;
  positivo esquenta, negativo esfria): pontos de −100 a 100, 0 neutro.
- `hue` (matiz): graus, −180 a 180.
- `gamma` (gama): 0.2 a 3, 1 neutro; maior clareia os meios-tons.
- `vignette` (vinheta): 0 a 100.
- `enabled`: `false` desliga mantendo os parâmetros.
- `lutPath`: caminho absoluto de uma **LUT 3D `.cube`** importada pelo
  usuário (`null` remove); `lutIntensity`: 0 a 100. No export o arquivo
  é lido, reamostrado para um Hald CLUT 512×512 e aplicado com
  `haldclut` antes dos demais ajustes (intensidade < 100 mistura com o
  original). Se o arquivo sumiu ou é inválido (ex.: LUT 1D), a
  exportação para com erro claro. **O preview não mostra a LUT** — só os
  demais ajustes; a seção **Cor (color grading)** das propriedades do
  clipe/imagem avisa, e é onde ficam os presets, sliders, importar/
  remover LUT e o reset.

Ordem de aplicação: LUT → temperatura → brilho/contraste/gama/saturação
→ matiz → vinheta, tudo **antes** da pilha de efeitos (blur/glow/sombra/
máscara agem sobre a imagem já corrigida).

Preview × export: contraste/saturação usam o mesmo fator nos dois;
brilho casa no cinza médio (CSS multiplicativo × `eq` aditivo) e diverge
nos extremos; gama é exata no export e aproximada por `brightness()` no
preview; temperatura usa `colortemperature` no export e `sepia()` (quente)
ou véu azul soft-light (frio) no preview; matiz gira em espaços de cor
diferentes (`hue-rotate` × `hue`); vinheta é gradiente radial no preview
e filtro `vignette` no export, com cantos aproximadamente iguais; a LUT
só aparece no export.

Exemplo aplicado ao Take (fundo quadro com preset quente e leve
contraste/saturação por cima — troque o id pelo do clipe de fundo em
`clips` no estado):
[`docs/examples/ai-edit-take-color-grade.json`](examples/ai-edit-take-color-grade.json).

### Null objects + parenting (`set_parent`)

Um **objeto nulo** (`add_element` com `kind: "null"`) é uma camada
invisível de controle, estilo After Effects: aparece só como marcador
(cruz + nome) no preview do editor, **nunca no vídeo exportado**. Ele tem
transform próprio — `x`/`y` (% do canvas, a âncora), `scale` (1 = neutra),
`rotation` (graus), `opacity` (0–1) — e aceita keyframes nas cinco
propriedades (`set_keyframes` com o id dele), como qualquer elemento.

`set_parent` vincula uma camada a um nulo; `parentId: null` desvincula:

```json
{ "op": "add_element", "id": "cam", "kind": "null", "text": "Câmera", "startMs": 0, "durationMs": 5000, "x": 50, "y": 50 }
{ "op": "set_parent", "id": "titulo-take", "parentId": "cam" }
{ "op": "set_parent", "id": "titulo-take", "parentId": null }
```

- `id` é o do **texto, elemento ou imagem sobreposta** (veja
  `texts`/`elements`/`overlays` no estado). Um nulo pode ter outro nulo
  como pai (cadeia). Legendas e barra de progresso não aceitam pai.
- O pai **só pode ser um objeto nulo** (não outra camada qualquer):
  pai inexistente/não-nulo, a própria camada ou vínculo que cria ciclo
  viram erro no painel e nada aplica.
- Semântica: o `x`/`y` (e keyframes de x/y) do filho continuam sendo a
  posição de design no canvas; o pai compõe por cima ao redor da âncora
  dele — mover o nulo (keyframe de x/y) desloca os filhos junto, escala e
  opacidade do pai **multiplicam** as do filho, rotação **soma**. Com o
  nulo parado (escala 1, rotação 0, sem keyframe de posição) vincular não
  faz o filho pular. Keyframes de qualquer ancestral animam todos os
  descendentes; o transform vale durante toda a janela do filho, mesmo
  fora da janela do nulo ou com o nulo oculto (`visible: false` só esconde
  o marcador). Remover o nulo desvincula os filhos.
- No editor: botão **Objeto nulo** no painel de elementos, seção **Pai
  (objeto nulo)** nas propriedades de texto/elemento/imagem (com
  desvincular) e transform + keyframes nas propriedades do nulo.
- Preview e exportação MP4 compõem o mesmo transform final (posição,
  escala, rotação e opacidade) por camada.

**Truque de parallax / câmera falsa:** dois nulos em "profundidades"
diferentes — fundo/imagem vinculados ao nulo de trás, textos ao da
frente — e keyframes de x/y nos dois na mesma direção com amplitudes
diferentes (fundo anda pouco, frente anda mais). Cada grupo segue o seu
nulo e a cena ganha profundidade sem mover camada por camada. Um único
nulo "câmera" com todos os filhos faz o pan/zoom conjunto da cena.

Exemplo aplicado ao Take (câmera com pan + leve zoom movendo título e
expressão juntos, fundo em parallax mais lento — troque os ids pelos do
estado): arquivo pronto em
[`docs/examples/ai-edit-take-parenting.json`](examples/ai-edit-take-parenting.json).

```json
{ "op": "add_element", "id": "cam-fundo", "kind": "null", "text": "Câmera fundo", "startMs": 0, "durationMs": 11000, "x": 50, "y": 50 }
{ "op": "add_element", "id": "cam-frente", "kind": "null", "text": "Câmera frente", "startMs": 0, "durationMs": 11000, "x": 50, "y": 50 }
{ "op": "set_keyframes", "id": "cam-fundo", "property": "x", "keyframes": [
  { "timeMs": 0, "value": 50, "easing": "easeInOut" },
  { "timeMs": 4000, "value": 47, "easing": "linear" }
] }
{ "op": "set_keyframes", "id": "cam-frente", "property": "x", "keyframes": [
  { "timeMs": 0, "value": 50, "easing": "easeInOut" },
  { "timeMs": 4000, "value": 42, "easing": "linear" }
] }
{ "op": "set_keyframes", "id": "cam-frente", "property": "scale", "keyframes": [
  { "timeMs": 0, "value": 1, "easing": "easeOut" },
  { "timeMs": 4000, "value": 1.08, "easing": "linear" }
] }
{ "op": "set_parent", "id": "TROCAR_PELO_ID_DA_IMAGEM_DE_FUNDO", "parentId": "cam-fundo" }
{ "op": "set_parent", "id": "titulo-take", "parentId": "cam-frente" }
```

### Pré-composições (`define_precomp` / `add_precomp_instance` / `remove_precomp_instance`)

Uma **pré-composição** agrupa camadas (textos, elementos — inclusive
objetos nulos, com parenting interno — e imagens sobrepostas) numa
definição reutilizável com nome, estilo After Effects. Cada **instância**
coloca a definição na timeline com `startMs` e transform próprios
(`x`/`y` em % do canvas, `scale`, `rotation` em graus, `opacity` 0–1,
`visible`, keyframes da instância). A mesma definição pode ser
instanciada várias vezes; **editar a definição reflete em todas as
instâncias**, porque preview e exportação renderizam pela expansão
(flatten) das instâncias em camadas comuns — nenhum caminho de render
novo. Legendas e barra de progresso não entram.

`define_precomp` cria a definição — ou **substitui** a de mesmo `id`
(é assim que a IA edita a definição). `layers` aceita, misturável:

- **id de camada existente** (`"fundo"` ou `{ "id": "fundo" }`): a camada
  é **copiada** para a definição (a original continua na timeline;
  remova-a explicitamente se quiser o comportamento "precompose" do
  After Effects). Tempos das copiadas são rebased: o menor `startMs`
  entre elas vira 0. Pai (nulo) só é preservado se o nulo também entrar
  na definição.
- **camada inline** com `type`: `"text"` (mesmos campos de `add_text`),
  `"element"` (mesmos de `add_element`, inclusive `vector`), `"image"`
  (`assetId` de um asset da biblioteca + `x`/`y`/`width`/`height`) ou
  `"precomp"` (instância aninhada de outra definição: `precompId` +
  transform). Tempos inline são **relativos ao início da
  pré-composição**. Inline aceita `keyframes`, `effects` e `parentId`
  (apontando para um nulo da própria definição). Sem `type`, o tipo é
  inferido (`kind` → elemento, `assetId` → imagem, `precompId` →
  aninhada, `text` → texto). Sem `id`, a camada ganha `camada-N`.

Uma definição pode conter instâncias de outras (aninhamento), mas
**nunca de si mesma**, direta ou indiretamente — ciclo vira erro e nada
aplica. A duração da definição é derivada (maior fim relativo das
camadas).

```json
{ "op": "define_precomp", "id": "card-expressao", "name": "Card de expressão", "layers": [
  { "type": "element", "id": "fundo", "kind": "shape", "shape": "rounded-rect", "startMs": 0, "durationMs": 3000, "x": 50, "y": 62, "width": 860, "height": 420, "color": "#111827", "opacity": 0.92, "entrance": "pop" },
  { "type": "text", "id": "expressao", "text": "TAKE A *PICTURE*", "startMs": 200, "durationMs": 2600, "x": 50, "y": 60, "fontSize": 84, "preset": "words" }
] }
{ "op": "add_precomp_instance", "id": "take-picture", "precompId": "card-expressao", "startMs": 1000 }
{ "op": "add_precomp_instance", "id": "take-break", "precompId": "card-expressao", "startMs": 5000, "textOverrides": { "expressao": "TAKE A *BREAK*" } }
{ "op": "remove_precomp_instance", "id": "take-break" }
```

- `add_precomp_instance` com `id` existente vira **update** dos campos
  enviados (reposicionar, trocar `textOverrides` etc.). `precompId`
  inexistente vira erro.
- **`textOverrides`**: `{ idDaCamada: "novo texto" }` troca o texto de
  camadas diretas da definição (texto ou título/faixa) só naquela
  instância — é o template de verdade: mesmo card, expressões
  diferentes. `null` limpa os overrides.
- **Transform da instância**: `x: 50, y: 50, scale: 1, rotation: 0` é
  identidade (camadas onde foram desenhadas). Mover `x`/`y` desloca o
  conjunto; `scale`/`rotation` ampliam/giram ao redor da âncora
  (`x`/`y`); escala e opacidade **multiplicam** as das camadas
  (preset/entrada e keyframes internos inclusos), rotação **soma** — a
  instância é um pai virtual (ver parenting). Keyframes da instância:
  no `add_precomp_instance` via `"keyframes": { "scale": [ ... ] }`
  (tempos relativos ao `startMs` da instância) ou depois com
  `set_keyframes`/`clear_keyframes` usando o **id da instância**.
  Keyframes de `x`/`y` são posições absolutas da âncora (substituem
  `x`/`y`); os de `scale`/`opacity` multiplicam a base e os de
  `rotation` somam.
- Na expansão, cada camada vira uma camada comum com id derivado
  `<instância>::<camada>` e tempos deslocados — preview, exportação
  MP4, efeitos, trim paths e parenting interno funcionam como sempre.
- No editor (painel **Texto → Pré-composições**): marcar camadas e
  **Criar pré-composição da seleção** (as originais saem da timeline e
  voltam como instância no mesmo lugar; Ctrl+Z desfaz), lista de
  definições com **Adicionar instância** no cursor, lista de instâncias
  com visibilidade/exclusão, ajuste numérico do transform da instância
  selecionada e faixa **PRÉ-COMP.** na timeline. Editar as camadas da
  definição e keyframes/overrides da instância é via ops da IA
  (mínimo viável documentado).

Exemplo aplicado ao Take (card de expressão instanciado 3× com textos
diferentes): arquivo pronto em
[`docs/examples/ai-edit-take-precomp.json`](examples/ai-edit-take-precomp.json).

### `set_expressions` / `clear_expressions`

Expressões em linguagem simples (sem código arbitrário), numa lista
**ordenada** por camada — a ordem é a de aplicação. `id` é o do texto,
elemento (inclusive objeto nulo) ou instância de pré-composição;
`set_expressions` substitui a lista inteira, `clear_expressions` limpa.
Legendas e barra de progresso não aceitam. No editor, a seção
**Expressões** das propriedades adiciona/edita/liga-desliga/remove.

Ordem de composição (preview e MP4 idênticos): base da camada →
keyframes → **expressões** → preset/entrada (escala/opacidade
multiplicam, slide soma) → pai. Tempos relativos ao início da camada.
Propriedades e unidades são as dos keyframes (`x`/`y` em % do canvas,
`scale`/`opacity` multiplicadores, `rotation` em graus):

- `wiggle { freqHz, amplitude, seed? }` — tremor suave determinístico
  somado ao valor: `base + amplitude * ruído(t)`, ruído em [-1, 1]
  (soma de senos com fases da `seed`; mesma seed = mesmo tremor no
  preview e no export). Amplitude na unidade da propriedade
  (`y: 0.8` = ±0,8% do canvas; `scale: 0.04` = ±4%).
- `loop { periodMs, from, to, easing?, pingpong? }` — oscila entre
  `from` e `to` (**valores absolutos**: substitui o valor dos keyframes
  naquela propriedade). Com `pingpong` (default), o período é
  ida+volta; sem, sobe e volta de uma vez. `easing` é curva de keyframe
  (default `easeInOut`).
- `pulse-audio { audioClipId | assetName, amount, smoothing? }` — segue
  a amplitude de um clipe de áudio/vídeo da timeline. O envelope (RMS a
  cada 50 ms, normalizado 0–1) é calculado no frontend a partir do
  arquivo (WebAudio) e viaja amostrado no payload de export, virando
  expressão FFmpeg linear por trechos — preview e MP4 pulsam igual.
  Em `scale`/`opacity`: `base * (1 + amount * envelope)`; em
  `x`/`y`/`rotation`: `base + amount * envelope`. `smoothing` 0–1
  suaviza o envelope. Prefira `audioClipId` (id do clipe no
  `ai-edit-state.json`); `assetName` vale o primeiro clipe daquele
  arquivo. Clipe mudo/removido ou arquivo que o WebView não decodifica
  = pulso 0 (a camada fica no valor base, sem erro).
- `drift { vx, vy }` — velocidade constante em % do canvas por
  segundo, só em `x` (usa `vx`) ou `y` (usa `vy`); diagonal = uma
  expressão em cada propriedade.

```json
{ "op": "set_expressions", "id": "m01", "expressions": [
  { "property": "y", "type": "wiggle", "enabled": true, "freqHz": 1.6, "amplitude": 0.8, "seed": 42 }
] }
{ "op": "clear_expressions", "id": "m01" }
```

Exemplo aplicado ao Take (TAKE com wiggle leve, ícone pulsando com a
narração e sublinhado em loop — ajuste o `assetName` para o arquivo de
narração do projeto):
[`docs/examples/ai-edit-take-expressions.json`](examples/ai-edit-take-expressions.json).

## Estado publicado (`ai-edit-state.json`)

Atualizado (debounce de 600 ms) sempre que textos/clipes/elementos/
imagens/pré-composições/playhead mudam, só com o modo ligado. As
definições vêm em `precomps` (`id`, `name`, `durationMs`, `layers` com
tipo/id/texto/tempos relativos) e as instâncias em `precompInstances`
(`id`, `precompId`, `startMs`, transform, `keyframes`, `expressions`, `textOverrides`). Cada texto/clipe/elemento/
imagem traz `effects` (a pilha normalizada) quando tem efeitos; clipes
e imagens trazem `colorGrade` (o grade normalizado, com preset/LUT)
quando têm ajuste de cor; textos,
elementos e instâncias trazem `expressions` (a lista normalizada) quando
têm expressões; elemento
`shape` traz `shape` e, quando vetorial, o `vector` normalizado; elemento
`background` traz o `background` normalizado. Textos,
elementos e imagens trazem `parentId` (id do objeto nulo pai ou `null`);
objetos nulos aparecem em `elements` com `kind: "null"` e o transform base
(`scale`/`rotation`/`opacity`):

```json
{
  "version": "1.0",
  "projectId": "…",
  "updatedAt": "2026-12-20T20:13:00.000Z",
  "playheadMs": 0,
  "texts": [{ "id": "b03", "text": "TAKE A *PICTURE*", "startMs": 8100, "endMs": 9700, "x": 50, "y": 72, "fontSize": 84, "color": "#ffffff", "accent": "#B8F34A", "preset": "pop", "visible": true, "keyframes": { "scale": [{ "timeMs": 0, "value": 0.8, "easing": "easeOutBack" }] } }],
  "captionsCount": 0,
  "clips": [{ "id": "…", "assetId": "…", "assetName": "cena-01-camera.jpg", "kind": "image", "timelineStartMs": 0, "sourceStartMs": 0, "sourceEndMs": 9800, "durationMs": 9800, "timelineEndMs": 9800 }],
  "assets": [{ "id": "…", "name": "cena-01-camera.jpg", "kind": "image", "durationMs": null }],
  "elements": [{ "id": "cam", "kind": "null", "text": "Câmera", "startMs": 0, "endMs": 5000, "x": 50, "y": 50, "visible": true, "parentId": null, "scale": 1, "rotation": 0, "opacity": 1, "keyframes": { "x": [{ "timeMs": 0, "value": 50, "easing": "easeInOut" }, { "timeMs": 2000, "value": 42, "easing": "linear" }] } }, { "id": "…", "kind": "title", "text": "Aprenda *inglês* de verdade", "startMs": 800, "endMs": 3800, "x": 50, "y": 30, "visible": true, "parentId": "cam", "keyframes": { "y": [{ "timeMs": 0, "value": 36, "easing": "easeOutExpo" }, { "timeMs": 500, "value": 30, "easing": "linear" }] } }],
  "overlays": [{ "id": "…", "assetName": "cena-01-camera.jpg", "startMs": 0, "endMs": 3000, "x": 50, "y": 50, "width": 480, "height": 480, "visible": true, "parentId": null, "effects": [{ "type": "mask-ellipse", "enabled": true, "x": 5, "y": 5, "w": 90, "h": 90, "feather": 24 }] }]
}
```

## Implementação

- Backend: `apps/desktop/src-tauri/src/ttk/commands/ai_edit.rs` — comandos
  `ai_edit_watch_start` / `ai_edit_watch_stop` / `ai_edit_write_state`;
  watcher por polling (400 ms, sem dependência nova) emitindo o evento
  `ai-edit:ops`. `projectId` validado como UUID (sem path traversal), como
  nos demais comandos de projeto.
- Frontend: `features/ai-edit/ops.ts` (parser/aplicador puro, textos +
  clipes + elementos + keyframes + efeitos) + painel/toggle em
  `EditorWorkspace.tsx`.
  Keyframes: modelo/interpolação puros em
  `features/motion-graphics/keyframes.ts`, UI em `KeyframeProperties.tsx`,
  exportação espelhada em `ttk/commands/export/keyframes.rs`.
  Efeitos: modelo/conversões CSS+FFmpeg puros em
  `features/motion-graphics/effects.ts`, UI em `EffectProperties.tsx`,
  exportação espelhada em `ttk/commands/export/effects.rs`.
  Color grading: modelo/presets/conversões CSS+FFmpeg puros em
  `features/motion-graphics/color-grade.ts`, UI em
  `ColorGradeProperties.tsx`, exportação espelhada em
  `ttk/commands/export/color_grade.rs` (parser `.cube` → Hald CLUT
  512×512 → `haldclut`; LUT só no export).
  Shape layers/trim paths: geometria/trim puros em
  `features/motion-graphics/shapes.ts`, UI na seção "Traço e trim paths"
  de `ElementProperties.tsx`, exportação espelhada em
  `ttk/commands/export/shapes.rs`.
  Null objects/parenting: modelo puro em
  `features/motion-graphics/parenting.ts` (`resolveTransform` reusado no
  preview), UI em `ParentProperties.tsx` + marcador em
  `ElementPreview.tsx`, exportação espelhada em
  `ttk/commands/export/parenting.rs` (a cadeia de nulos viaja no payload
  de cada filho; o nulo em si não renderiza).
  Expressões: modelo/amostragem puros em
  `features/motion-graphics/expressions.ts` (wiggle/loop/pulse-audio/
  drift, envelope amostrado), envelope de áudio em
  `features/motion-graphics/audio-envelope.ts` (WebAudio decode + RMS
  50 ms), UI em `ExpressionProperties.tsx`, exportação espelhada em
  `ttk/commands/export/expressions.rs` (fórmula fechada no FFmpeg;
  pulse-audio interpola o envelope que viaja no payload).
  Pré-composições: modelo/expansão puros em
  `features/motion-graphics/precomp.ts` (instância = pai virtual
  invisível sobre o parenting; ids derivados `<instância>::<camada>`,
  tempos deslocados, ciclo rejeitado), persistidas nos campos
  `precomps`/`precompInstances` da timeline, expandidas no preview
  (`EditorWorkspace.tsx`) e no payload de export
  (`features/export/payload.ts`) — o Rust não muda. UI mínima no painel
  Texto + faixa PRÉ-COMP. na timeline. Aplicar usa
  os setters existentes (`setMotion`/`setClips`/`setMotionElements`), então
  o autosave persiste
  normalmente; o playhead não se move e o último elemento tocado fica
  selecionado. `add_media` com `path` pré-importa via `import_media_files`
  e atualiza a biblioteca (`onAssetsImported`) antes de aplicar as ops.
- Desligado = nenhum watcher rodando.

## Animador de texto por palavra/letra

Preset `none` (sem animação, estático — ver `add_text` acima) vale em
`add_text`/`update` e na UI ("Sem animação"); preview e export FFmpeg não
aplicam entrance. Presets de texto `words` (palavra por palavra: sobe + fade + leve escala),
`letters` (letra por letra: pop com overshoot) e `words-slide` (palavras
deslizando da esquerda), estilo After Effects. Valem em `add_text`/`update`
como qualquer preset; parâmetros opcionais por camada:

- `staggerMs` — atraso entre unidades (default 90 palavras / 45 letras)
- `unitDurationMs` — duração da entrada de cada unidade (default 450)
- `textEasing` — `easeOutExpo` (default palavras) | `easeOutBack`
  (default letras, overshoot) | `linear`
- `risePx` — distância do deslocamento em px do canvas (default 42)
- `exitFade` — `true` = fade out nos últimos 250 ms

`*palavra*` continua sendo destaque (accent) unidade a unidade; ícone,
espaços e quebras de linha são respeitados. Preview e exportação FFmpeg
usam as mesmas curvas/tempos (`textAnimatorUnits` em
`features/motion-graphics/model.ts`, espelhado em `export.rs`).

Exemplo aplicado ao Take (expressões em `words`, TAKE gigante em
`letters`): [`docs/examples/ai-edit-take-animator.json`](examples/ai-edit-take-animator.json).

```json
{ "op": "update", "id": "s0a", "preset": "words", "staggerMs": 110, "exitFade": true }
{ "op": "update", "id": "m01", "preset": "letters", "staggerMs": 70, "unitDurationMs": 520 }
```


## Ícones Lucide em textos

`add_text`/`update` aceitam `lucideIconName` (ex.: `camera`, `armchair`, `shower-head`, `car-taxi-front`, `pill`, `hourglass`, `coffee`), `lucideIconAnchor` (`left|right|top|bottom`), `lucideIconSize` e `lucideIconColor`. Ícone Lucide aparece no preview e no MP4 exportado (PNG). Emoji em `icon`/texto é só preview: no export é omitido limpo, nunca vira caixa vazia. Exemplo: `docs/examples/ai-edit-take-icons.json`.

## Edição completa por IA (demais domínios)

O mesmo modo cobre o restante do aplicativo. Cada tela tem um painel
**Editar como IA** com os caminhos exatos; os arquivos vivem em
`app_data/ai-edit/<contexto>[/<id>]/ai-edit.json` (+ `ai-edit-state.json`),
com o mesmo contrato: baseline ao ligar (não reaplica), escrita parcial
ignorada, JSON inválido rejeitado sem quebrar, erro por op no painel sem
impedir as demais, autosave pelos setters/comandos existentes. Um watcher
por contexto — ligar um domínio não desliga outro (o ttk continua em
`ttk/projects/<projectId>/`, contexto `ttk`).

Envelope com contexto (recomendado fora do ttk; contexto errado não aplica):

```json
{ "version": "1.0", "context": "voice", "ops": [ /* ... */ ] }
```

### `voice` — Audio Studio
Estado: segmentos do roteiro, parâmetros, vozes, favoritos, biblioteca.
Ops: `add_segment` (id/text/title/voiceId/language/seed/index),
`update_segment`, `remove_segment`, `reorder_segments` (ids completos),
`clear_segments`, `set_text`, `apply_script` (junta segmentos no texto),
`select_voice` (voiceId ou voiceName), `set_params` (title/language/seed/
accentInstruction/accentGuidance/cloneConditioning), `generate`
(segmentId opcional — gera de verdade; um por arquivo é o recomendado),
`set_default_voice`, `rename_audio`, `favorite_audio`.
Segmentos persistem no aparelho (localStorage). Exemplo:
[`examples/ai-edit-voice.json`](examples/ai-edit-voice.json).

### `cues` — Editor de Mídia/Legendas (por projeto+mídia)
Estado: cues com timing/texto/speaker/tradução/palavras, playhead, seleção.
Ops: `add_cue` (startMs/endMs/text/speaker/language/translation),
`update_cue` (texto/timing/speaker/language/translation; editar texto ou
timing invalida o alinhamento de palavras, salvo `keepAlignment:true`),
`remove_cue`, `split_cue` (atMs ou wordIndex; firstText/secondText),
`merge_cues` (ids), `set_translation`, `set_speaker` (id ou fromSpeaker),
`shift_cues` (deltaMs/fromMs), `select_cue` (seek opcional),
`clear_cues` (exige `confirm:true`), jobs `start_transcription`/
`start_alignment`/`start_translation`/`export_package`/`send_to_ihub`/
`update_ihub_cues` (lessonId + didactics opcional: corrige as cues de
uma lição draft existente; ver produção e conexão iHub).
Autosave imediato
(save_project_subtitles/translations); o playhead não se move sozinho.
Exemplo: [`examples/ai-edit-cues.json`](examples/ai-edit-cues.json).

### `projects` — Home de projetos
Ops: `create_project` (name/projectType ttk_media|novelinha|youtube_lesson|original/open),
`rename_project` (id ou name + newName), `set_project_status`,
`open_project`, `delete_project` (exige `confirm:true`).
**Controle 100% interno (22/12/2026)** — sem clique manual/foreground:
`navigate` (view home|settings|audio|project|production; project exige
id/name), `open_editor` (projectId ou name + assetId opcional: abre o
projeto E o editor de cues), `close_editor`, `focus_production` (abre
projeto+editor da produção ativa), `pause_production` (pausa a produção ativa SEM deletar: estado/etapa/pedido
preservados, fila liberada pra outra começar) e `resume_production`
(id/name opcionais; retoma pausada — com outra ativa, alterna pausando a
ativa; nunca duas simultâneas), `set_ml_guided` (lessonId + enabled: troca o formato
de lesson draft existente sem reimportar; na didática nova, incluir
`guided_explore_enabled: true` no set_didactics). Ops de cues da produção são aplicadas pelo serviço de
fundo no estado persistido mesmo com o editor aberto (aplicador único;
a tela recarrega ao ser avisada) — editor aberto nunca pausa a produção.
Ops escritas antes da tela abrir não se perdem: o watcher emite o
conteúdo atual ao ligar e cada conteúdo é aplicado uma única vez
(dedupe por hash persistido).
Exemplo: [`examples/ai-edit-projects.json`](examples/ai-edit-projects.json).

### `media` — Mídia única do projeto (por projeto)
Ops: `import_media` (um path absoluto; associa direto ao projeto),
`import_from_url`/`create_production` (link + recorte + pipeline, ver
produção completa), `rename_media`, `open_editor`, `export_package`
(path opcional; sem path abre o salvar do pacote iHub), `send_to_ihub`
(envia o pacote em memória ao iHub como draft; ver conexão iHub).
Exemplo: [`examples/ai-edit-media.json`](examples/ai-edit-media.json).

### `settings` — Configurações
Ops: `set_default_voice`, `create_voice_design` (name/instruction),
`save_provider` (provider/name/endpoint/model — **sem chave**),
`select_tab` (dependencies|voices|providers|ihub — só navega). Segredos
nunca entram pelo modo IA (campo apiKey/secret/password/token, em qualquer
nível, é rejeitado) e instalar/remover dependências e conectar o iHub
continuam na UI, de propósito: são ações destrutivas/pesadas ou com
credencial, com confirmação visual. Estado traz `ihub: {connected,
baseUrl}` — nunca o token.
Exemplo: [`examples/ai-edit-settings.json`](examples/ai-edit-settings.json).

Limites honestos: clonagem de voz por áudio de referência (upload de
arquivo) e exportação de vídeo do ttk continuam pela UI. QA visual no
Windows é do usuário, como no ttk.

## Modo IA ligado por padrão + produção ponta a ponta (2026-12-20)

O modo IA **inicia ligado** em todas as telas (ttk, voice, cues, projects,
media, settings): abrir a tela/projeto ativa o watcher e publica o estado,
sem clique. Ops escritas antes de abrir são aplicadas ao ligar, uma única vez (dedupe por hash).
Desligar no painel persiste a preferência por contexto neste aparelho
(`nova-ai-edit:<contexto>`). O painel é uma **barra fina no topo da tela**
(status do watcher real: LIGADO só com watcher de pé e publicando;
LIGANDO…/DESLIGADO/ERRO nos outros casos), recolhida por padrão — Detalhes
(paths/hint) abre em overlay sobre o conteúdo, sem empurrar preview/player
nem timeline, no Editor de Mídia e no ttk.

### Mídia única do projeto
Projeto "Mídia e legendas" tem **uma mídia associada direto**
(`media_asset_id` no projeto) — não existe mais a área "Arquivos
vinculados / Conteúdo do projeto". Importar arquivo ou recortar do
YouTube associa a mídia ao projeto na hora. Migração de projetos antigos:
a primeira mídia vinculada (vídeo preferido) vira a mídia do projeto;
excedentes ficam preservados em `media.json` como legado
(`legacyMediaCount` no estado), sem perda de dados e fora da UI.
Estado do contexto `media`: `media` (única ou null), `legacyMediaCount`,
`production`. `import_media` aceita um arquivo por vez.

### Produção completa por link + recorte — QUIETA, em segundo plano

Uma op faz tudo "por baixo dos panos", **sem abrir telas** (Juliano,
21/12/2026): nada de navegar para o projeto/editor, roubar foco ou abrir
diálogos — ele pode estar usando o Nova em outra coisa. Quem executa é o
serviço de fundo montado no App; progresso só pelo estado publicado e pelo
indicador discreto do TaskCenter (que não navega sozinho).

```json
{ "version": "1.0", "context": "projects", "ops": [
  { "op": "create_production",
    "url": "https://www.youtube.com/watch?v=...",
    "start": "0:00", "end": "0:58" }
] }
```

- **Sem `steps`: fluxo completo sem interface** — `transcribe → align →
  divide → translate → didactics → send_ihub` (até a lição rascunho no
  iHub; speaker/shadowing continuam manuais). Atalho equivalente:
  `"steps": ["lesson"]` (também `full`/`completo`/`aula`).
- **Com `steps` explícitos**: respeita exatamente o pedido, na ordem
  canônica `transcribe → align → divide → translate → didactics → export →
  send_ihub`. Produção clássica sem `send_ihub` não envia nada.
- **Multitarefas** (Juliano, 27/12/2026): até **5 criações produzem ao
  mesmo tempo** em segundo plano; só uma é visualizada por vez e trocar
  de tela/projeto não para as demais. A 6ª entra na fila persistida
  (`productionQueue`) e começa quando uma vaga libera. Tarefas leves
  rodam em paralelo; **fila serial só para o pesado**: exportação,
  transcrição, alinhamento word-by-word e render HyperFrames (1 por vez,
  para não travar o PC). Central de processamento mostra cada produção
  com progresso e pausar/encerrar individual.
- **Conflito com a tela dele**: se o editor DESTE projeto estiver aberto
  (escolha do Juliano), etapas que mutam cues (transcrever/alinhar) pausam
  com `status: "paused"` e mensagem clara, retomando ao fechar o editor;
  ops de resposta são aplicadas pelo editor aberto, nunca em duplicidade.
- `name` opcional; sem ele, o projeto nasce com o título do vídeo.
- Recorte: `start`/`end` em segundos ou `"mm:ss"`/`"hh:mm:ss"`, ou
  `startMs`/`endMs`. Sem `end`, vai até o fim do vídeo.
- `quality`: **melhor resolução sempre** por padrão (sem `quality`, ou
  `quality: 0`/`"best"` = melhor disponível na fonte — o vídeo também
  vira mídia TikTok). `quality: 720` etc. (altura máxima 144–2160) é
  teto explícito e continua respeitado. O cache compartilhado registra
  a altura pedida (`maxHeight` no manifesto) e só reusa se satisfaz o
  pedido: cache antigo em 1080 não serve para "melhor" — baixa de novo
  na melhor, sem degradar em silêncio. O mesmo padrão vale para os
  downloads manuais (Mídia e legendas e TTK): o seletor nasce em
  "Melhor disponível" e teto é escolha explícita.
- `language` (transcrição/
  alinhamento), `exportPath` (**obrigatório** para a etapa `export` em
  segundo plano — sem diálogo de salvar; sem ele a produção falha com
  erro claro).
- Fluxo: consultar vídeo → criar projeto "Mídia e legendas" → baixar →
  recortar e associar → transcrever → alinhar → dividir por falante
  (agente) → traduzir (agente) → didática (agente) → enviar ao iHub.
  Nenhuma etapa abre tela.
- No contexto `media`, `import_from_url`/`create_production` faz o mesmo
  dentro do projeto atual (sem abrir o editor). Exemplo:
  [`examples/ai-edit-producao-completa.json`](examples/ai-edit-producao-completa.json).

### Como o agente acompanha (sem olhar a tela)
O estado publicado (`ai-edit-state.json`) dos contextos projects/media/
cues traz `production`: `stage` (inspect|create_project|download|trim|
transcribe|align|divide|translate|didactics|export|send_ihub|done|failed),
`status` (running|waiting_agent|paused|completed|failed), `percent`,
`message`, `error`, `projectId/projectName`, `assetId/assetName`,
`artifacts` (original, trecho, pacote com path), `cuesCount`,
`translationsCount`. No contexto `projects` há também `productionQueue` e
`lastProduction`. No contexto `cues` da produção — publicado pelo serviço
de fundo mesmo sem editor aberto (`background: true`) — há `agentRequests`,
`cues` completas com tradução, `cuesCount`, `translationsCount`,
`alignedCues` e `lastOpsErrors` (erros das últimas ops aplicadas).

### Jobs avulsos no contexto `cues`
`start_transcription` (language/localModel; com cues existentes exige
`confirm:true`, pois apaga cues/traduções), `start_alignment` (language),
`start_translation` (com tradução existente exige `confirm:true`),
`export_package` (path/exportPath opcional), `send_to_ihub` (didactics
opcional; ver conexão iHub). Mesmos handlers dos botões.

### Divisão, tradução e didática são pedidos ao agente (sem interface)

As etapas `divide`, `translate` e `didactics` da produção (e o job
`start_translation`/botão manual "Traduzir", para tradução) **não chamam
provedor externo nem exigem tela aberta**. Cada uma cria um pedido pendente
publicado em `agentRequests` no estado dos contextos cues/media/projects,
com as cues completas, pausa a produção em `waiting_agent` e espera a
resposta do agente no contexto `cues` da produção — o serviço de fundo
aplica as ops sem editor aberto:

```json
{ "id": "agent-req-...", "kind": "divide|translate|didactics",
  "context": "cues", "projectId": "...", "assetId": "...",
  "cues": [{ "id": "cue-1", "startMs": 0, "endMs": 2000, "text": "...",
             "translation": "... (só no pedido de didática)" }],
  "targetLanguage": "pt-BR", "status": "pending",
  "createdAt": "...", "source": "production|job|manual",
  "productionId": "...|null", "completedAt": null }
```

- **`divide`** (entre align e translate): o agente divide cues com mais de
  um falante via ops `split_cue` (quantas precisar; **nenhuma também vale**)
  e fecha com `{ "op": "complete_agent_request", "id": "..." }`. Só split —
  rotular speaker continua manual. As cues resultantes alimentam tradução,
  didática e envio.
- **`translate`**: ops `set_translation` por cue + fechamento explícito, ou
  detecção automática (todas as cues do pedido com tradução não-vazia ⇒
  `completed`). Pedido novo limpa as traduções atuais; pendente com as
  mesmas cues é reaproveitado, preservando traduções parciais.
- **`didactics`** (cues já divididas e traduzidas no pedido): o agente
  responde com `{ "op": "set_didactics", "didactics": {...} }` (mesma forma
  e validação do `send_to_ihub`, segredo em qualquer nível rejeitado) e
  fecha com `complete_agent_request`. Fechar sem `set_didactics` **não**
  conclui o pedido — volta erro e o agente corrige sem perder o ponto. Ao
  guardar, o Nova resolve e persiste o **tempo exato de cada corte**
  (`moments[].cut = {cueId, startMs, endMs}`, das cues do projeto) junto
  à didática — é o que alimenta o projeto TikTok dos moments. O `cut` é
  dado local: é removido antes de enviar ao iHub. A
  didática fica guardada na produção e por projeto+mídia: a etapa
  `send_ihub` seguinte a usa automaticamente, e um `send_to_ihub`
  posterior no mesmo projeto também — inclusive o envio headless pelo
  contexto `projects`, sem repetir o payload. Se o payload
  `didactics` já vier na op de produção, a etapa é dispensada.

Enquanto espera: `production.status: "waiting_agent"` com `stage`
divide/translate/didactics e message "Aguardando a IA (Jokeborg) dividir
por falante… / traduzir… / montar a didática…" (sem erro); o painel mostra
o chip de espera correspondente. Ao fechar, o fluxo retoma sozinho da
próxima etapa. Pedidos persistem em localStorage: fechar/reabrir o app com
pedido pendente retoma do mesmo ponto. Botão manual "Traduzir" com modo IA
desligado não cria pedido: avisa para ativar o modo IA ou usar o pacote
externo (baixar TXT / importar JSON, que continua existindo).

Limites honestos: download depende do yt-dlp/FFmpeg instalados (a tela de
dependências continua na UI); URL precisa ser do YouTube (validação do
backend); alinhamento precisa do idioma registrado ou informado na op
(`language`) — sem idioma, a produção falha com erro claro em vez de
perguntar na tela; ops escritas enquanto o app está fechado viram baseline
do watcher ao reabrir (reescreva o arquivo para reaplicar); jobs avulsos
`start_transcription`/`start_alignment` fora de produção continuam no
editor — em segundo plano, use `create_production`.

## Área segura do TikTok + *destaque* (21/12/2026)

O preview TTK mostra por padrão o guia de área segura do TikTok
(zonas da interface + retângulo útil x 4–82%, y 15–78%; toggle
"Área segura" no transporte, preferência persistida). É só guia de
preview — nunca entra no export. Texto com centro fora do retângulo
útil gera aviso no transporte. Ao posicionar textos via ops, mire
x ≤ 82 e y entre 15 e 78.

`*palavra*` = destaque na cor `accent` em TODOS os presets de texto
(pop/slide/zoom/impact/composition/typewriter/words/letters/
words-slide), preview e export. Asterisco sem par é literal.


## Conexão iHub: enviar lição draft + didática (21/12/2026)

O Nova envia a lição direto para o iHub English pela API autenticada,
**sempre como rascunho** (`draft` é garantia do servidor; o Nova não tem
rota nem escopo para publicar). O Juliano valida e publica no admin.
Speaker/shadowing continuam manuais dele; a didática enviada é a completa
(Learning Moments, ditado, revisão).

### Conexão é UI-only (token nunca entra por op)

Configurações → aba **Conexão iHub**: URL base (padrão
`https://ihubenglish.com`, HTTPS obrigatório; http só localhost em dev) +
token pessoal de admin (`ihub_pat_...`, escopos `lessons:import` e
`lessons:didactics`, gerado no admin do iHub). **Salvar** guarda o token
no cofre do sistema operacional (keyring/Windows Credential Manager,
serviço `nova-generator-ihub`) pelo backend Rust e limpa o campo;
**Testar conexão** faz ping autenticado e mostra nome/email/escopos;
**Desconectar** remove o token do cofre. Depois de salvo, o frontend nunca
mais vê o token: quem lê do cofre e faz HTTP é o backend. Token não vai
para arquivo (só a URL base fica em `ihub-connection.json`), localStorage,
log, estado publicado nem mensagem de erro. Qualquer campo
`token`/`apiKey`/`secret`/`password` (e variações) em op — em qualquer
nível, inclusive dentro de `didactics` — é rejeitado antes de enviar.
Sem conexão, o envio falha com "conecte o iHub nas Configurações".

### Op `send_to_ihub` (contextos `media` e `cues`)

```json
{ "version": "1.0", "context": "cues", "ops": [
  { "op": "send_to_ihub",
    "didactics": {
      "moments": [
        { "cueOrder": 1, "expression": "while", "meaningPt": "enquanto",
          "explanation": "Liga duas ações ao mesmo tempo.",
          "structure": "while + sujeito + verbo",
          "examples": [
            { "en": "Wait while I cook.", "pt": "Espera enquanto eu cozinho." }
          ] }
      ],
      "dictation": { "cueOrders": [1, 2] },
      "review": { "fromMoments": true }
    } }
] }
```

Gera o pacote em memória (mesmo payload do `export_package`, sem diálogo
nem arquivo) e faz `POST /api/v1/integrations/nova/lessons/import`. Se
`didactics` estiver presente **e** o import criar (201), envia
`POST /api/v1/integrations/nova/lessons/{id}/didactics` com
`{moments:[{cueOrder, expression, meaningPt, explanation, structure?,
examples:[{en, pt, audioBase64?}]}], dictation:{cueOrders:[]},
review:{...}}` (review opcional, alimentada pelos moments). Forma e
tamanhos são validados no frontend e de novo no backend (limites de
itens/caracteres/payload); campos extras são tolerados.

- **Duplicata (409 `duplicate_lesson`)**: bloqueia e avisa — a didática
  **não** é enviada e o estado publicado vira `ihub.status: "duplicate"`
  com `lessonId`/`adminUrl` da lição existente. Não é erro da produção.
- **Didática recusada depois do import**: a lição draft já existe; o estado
  vira `error` com `lessonId`/`adminUrl` preservados e aviso para não
  reenviar o import (viraria duplicata).
- **Sem retry automático** de import (nem de didática): falha de
  rede/HTTP vira erro sanitizado (sem headers/corpo bruto/token) e a
  decisão de tentar de novo é humana/do agente, via nova op.

### Op `send_to_ihub` no contexto `projects` (envio headless de qualquer projeto)

Projeto já existente — concluído ou não, aberto ou fechado, com ou sem
produção ativa — também envia **sem abrir tela nenhuma**: a op vai no
arquivo do contexto `projects` e quem executa é o serviço de fundo
(mesmo pacote, mesma didática, mesmo token do cofre). Zero navegação,
zero abertura de projeto/editor, zero foco roubado, zero diálogo.

```json
{ "version": "1.0", "context": "projects", "ops": [
  { "op": "send_to_ihub",
    "projectId": "4cd2caf260f64269b6ab27ae12b2669b",
    "didactics": {
      "moments": [
        { "cueOrder": 1, "expression": "while", "meaningPt": "enquanto",
          "explanation": "Liga duas ações ao mesmo tempo.",
          "examples": [
            { "en": "Wait while I cook.", "pt": "Espera enquanto eu cozinho." }
          ] }
      ],
      "dictation": { "cueOrders": [1, 2] }
    } }
] }
```

- `projectId` (ou `id`, ou `name`/`projectName`) precisa ser de um
  projeto existente da lista publicada no estado `projects`; projeto
  inexistente ou de vídeo (`ttk_media`) volta erro na op, sem enviar.
- `assetId` opcional escolhe a mídia (estrito: inexistente = erro);
  sem ele, usa a mídia do projeto (`mediaAssetId` do estado) ou o
  primeiro vídeo. Projeto sem mídia ou sem cues vira estado `error`
  com mensagem clara, sem import.
- `didactics` opcional: omitida, usa a didática guardada por
  projeto+mídia (op `set_didactics` anterior), se houver; informada,
  é validada igual (segredo em qualquer nível rejeita) e fica guardada
  para reenvios futuros sem repetir o payload.
- Duplicata (409) vira `ihub.status: "duplicate"` com
  `lessonId`/`adminUrl` da lição existente e **sem** enviar didática;
  erro de rede/auth vira `error` sanitizado (sem token). Sem retry
  automático do import. Todos os envios (etapa da produção, op no
  editor, headless) são serializados: um por vez.
- Com o editor daquele projeto aberto não há aplicação dupla: a op só
  é aplicada pelo contexto `projects`, e o pacote lê as cues
  persistidas (o editor salva a cada edição). A tela do Juliano não muda.

### Op `update_ihub_cues` (contextos `cues` e `projects`) — corrigir draft existente

Fala misturada/cue longa descoberta **depois** do import não precisa
de lição nova (duplicata é 409): a op manda as **cues atuais do
projeto** para `POST /api/v1/integrations/nova/lessons/{id}/cues`
(mesmo token e escopo `lessons:didactics` — nenhum token novo) e o
servidor substitui as cues da lição **draft** transacionalmente
(tempos relativos ao recorte, como no import; o offset é o gravado na
lição). Com `didactics` presente, ela é **reaplicada em seguida**
(moments/ditado/revisão já com os `cueOrder`s novos); omitida no
contexto `projects`, usa a didática guardada por projeto+mídia, se
houver. Lição **publicada é recusada (409)** — nada é publicado nem
duplicado por aqui. Reenviar a op é idempotente.

Contexto `cues` (usa as cues da tela/produção, já com os `split_cue`/
`set_translation` das ops anteriores aplicados):

```json
{ "version": "1.0", "context": "cues", "ops": [
  { "op": "split_cue", "id": "cue-7", "atMs": 14200,
    "firstText": "Wait, what?", "secondText": "You heard me." },
  { "op": "update_ihub_cues", "lessonId": 9,
    "didactics": {
      "moments": [
        { "cueOrder": 8, "expression": "you heard me", "meaningPt": "você me ouviu",
          "explanation": "Confirma o que foi dito, sem repetir.",
          "examples": [
            { "en": "You heard me, now go.", "pt": "Você me ouviu, agora vai." }
          ] }
      ],
      "dictation": { "cueOrders": [7, 8] }
    } }
] }
```

Contexto `projects` (headless, cues persistidas de qualquer projeto,
quieto em segundo plano — mesmo caminho do envio headless):

```json
{ "version": "1.0", "context": "projects", "ops": [
  { "op": "update_ihub_cues", "projectId": "4cd2caf260f64269b6ab27ae12b2669b",
    "lessonId": 9,
    "didactics": { "moments": [ "..." ], "dictation": { "cueOrders": [7, 8] } } }
] }
```

- `lessonId` é obrigatório (id numérico da lição draft, ex.: `9`).
  No contexto `projects`, `projectId` (ou `id`/`name`/`projectName`)
  também é obrigatório e `assetId` opcional escolhe a mídia (estrito).
- Pré-validação no Nova (e igual no servidor): 1–500 cues, ordem
  sequencial/cronológica e a regra por cue — **máx. 84 caracteres e
  15 palavras** (EN; PT equivalente), um falante por cue. Cue fora da
  regra volta erro com a ordem dela: quebre com `split_cue` e reenvie.
- Resultado no estado publicado: `ihub.status: "updated"` com
  `lessonId`/`adminUrl` e as contagens (`cues`/`inserted`/`updated`/
  `removed`, ou as da didática reaplicada). Se as cues entrarem e a
  didática falhar, vira `error` sanitizado com as contagens das cues
  preservadas — corrija a didática e reenvie a op. Sem retry
  automático; token nunca aparece em op, estado ou erro.
  Exemplo: [`examples/ai-edit-update-ihub-cues.json`](examples/ai-edit-update-ihub-cues.json).

### Etapa `send_ihub` na produção

`create_production`/`import_from_url` aceita o step opcional
`send_ihub` (ordem canônica: transcribe → align → divide → translate →
didactics → export → send_ihub) e o campo opcional `didactics` (mesma
forma da op; presença de `didactics` implica a etapa e dispensa a etapa
`didactics`). Sem `steps`, o padrão já inclui `send_ihub` (fluxo completo
sem interface); com steps explícitos sem `send_ihub` nem `didactics`, a
produção clássica não envia nada. A etapa roda em segundo plano, inclusive
na retomada após os pedidos ao agente, usando a didática da etapa
`didactics`/guardada no projeto quando presente.

### Estado publicado

Contextos `projects`/`media`/`cues` publicam `ihub` (e `production.ihub`
quando a produção tem a etapa):

```json
{ "status": "idle|sending|created|duplicate|updated|error",
  "lessonId": 123, "adminUrl": "https://ihubenglish.com/admin/...",
  "title": "...", "message": "...", "error": null,
  "didactics": { "moments": 5, "dictation": 8 },
  "projectId": "...", "projectName": "...",
  "updatedAt": "2026-12-21T..." }
```

`didactics` traz as contagens devolvidas pelo servidor. `projectId`/
`projectName` identificam o projeto de origem do envio. No contexto
`projects`, o `ihub` publicado é o envio **mais recente** (etapa da
produção ou envio headless por projeto, pelo `updatedAt`). Nunca há token
nesse estado. Ping de referência: `GET /api/v1/integrations/nova/ping`
→ `{ok, user:{name,email}, scopes:[...]}` (401 token inválido, 403 sem
escopo) — usado só pelo botão Testar conexão.

## Learning Moments → projeto TikTok (21/12/2026)

Ideia do Juliano: os Learning Moments viram mídia TikTok. Ao terminar o
envio ao iHub — etapa `send_ihub` da produção, envio headless pelo
contexto `projects` ou op `send_to_ihub` em `media`/`cues` — com
resultado `created` **ou** `duplicate` (a lesson já existe) e didática
com moments, o job **continua quieto em segundo plano** e cria UM
projeto de vídeo vertical (9:16, canvas 1080×1920) chamado
`TikTok — <título da lesson>`, contendo **todos os cortes dos moments**
na ordem da didática:

- **Nenhum download novo** (Juliano: "vamos aproveitar o vídeo baixado
  no início do projeto"): os cortes são referências de tempo (in/out)
  sobre o mesmo vídeo já baixado — que agora baixa sempre na melhor
  resolução. O asset no projeto TTK é um **hardlink** para esse arquivo
  quando ele já vive nos dados do app (zero duplicação em disco); se o
  link falhar (outro volume/filesystem), cai para **uma cópia única do
  vídeo inteiro** — nunca um arquivo por corte.
- Cada corte usa o tempo exato salvo na didática (`moments[].cut`),
  com folga de **±300ms** (clampada ao início/duração) para não cortar
  o começo/fim da fala. Cortes contíguos na timeline, sem transição.
- Cada corte tem **legenda EN + tradução PT simultâneas** (caption
  bilíngue do TTK: EN em cima, PT menor embaixo, fundo preto 76%),
  sincronizada à fala dentro do clip (sem a folga), posicionada dentro
  da safe area útil do TikTok (centro x=43%, largura 76% ⇒ 5–81%;
  y=68%, dentro de 15–78%). Cue sem tradução PT gera legenda só EN e a
  mensagem do estado avisa quantas ficaram sem PT.
- Enquadramento: canvas 9:16 do projeto TTK; no export o clip
  preenche o canvas com corte central (comportamento atual do TTK para
  qualquer clip horizontal). Ajuste fino (fundo desfocado, zoom,
  posição) é edição posterior do agente/Juliano no projeto.
- **Idempotência**: um projeto TikTok por projeto de origem (registro
  persistido + nome como reserva). Reenvio/duplicata encontra o
  existente (`tiktok.status: "exists"`) e não cria outro. Falha ao
  criar não reprova o envio ao iHub já concluído — vira
  `tiktok.status: "error"` com o motivo, e projeto vazio criado no
  caminho é removido (sem órfão).
- **Narração não nasce automática**: o projeto nasce só com cortes +
  legendas. O agente apresenta o texto/roteiro da narração da "aula"
  do TikTok ao Juliano e **espera a aprovação** antes de gerar voz ou
  montar o vídeo (regra dele: roteiro antes de gerar voz).

### Op manual `create_tiktok_project` (contexto `projects`)

Para lessons já enviadas (ex.: Monstros S.A., Suits) ou para gerar sem
reenviar ao iHub:

```json
{ "version": "1.0", "context": "projects", "ops": [
  { "op": "create_tiktok_project",
    "projectId": "4cd2caf260f64269b6ab27ae12b2669b" }
] }
```

- `projectId` (ou `id`, ou `name`/`projectName`) do projeto de mídia e
  legendas da lesson; projeto inexistente ou `ttk_media` volta erro.
- `assetId` opcional (estrito); sem ele, a mídia do projeto/primeiro
  vídeo — sempre a mídia **já baixada** daquele projeto, sem download.
- Didática guardada antiga sem `cut`: os tempos são resolvidos das
  cues persistidas e persistidos junto à didática. Sem didática
  guardada, sem mídia ou sem cues: erro claro no estado, nada criado.
- `padMs` opcional (0–2000, padrão 300) ajusta a folga dos cortes;
  `title` opcional muda o nome (`TikTok — <title>`); `force: true`
  cria um projeto novo mesmo já existindo um (padrão: idempotente).
- Projetos antigos baixados em 1080 reusam esse arquivo como está —
  não há re-download automático para "melhorar" lesson antiga.

### Estado publicado do projeto TikTok

Contexto `projects` publica `tiktok` (último resultado) e
`tiktokProjects` (registro por projeto de origem); `production.tiktok`
e o estado `cues` da produção trazem o mesmo objeto, e o estado `cues`
traz também `momentCuts` (tempo exato de cada moment):

```json
{ "status": "idle|creating|created|exists|error",
  "sourceProjectId": "...", "lessonId": 7,
  "ttkProjectId": "<projeto Nova ttk_media>",
  "ttkEditorProjectId": "<id do editor TTK / contexto ai-edit ttk>",
  "name": "TikTok — ...", "cutsCount": 10, "totalMs": 42300,
  "cuts": [{ "index": 0, "cueOrder": 4, "expression": "...",
             "meaningPt": "...", "clipId": "...", "captionId": "...",
             "sourceStartMs": 1000, "sourceEndMs": 3000,
             "clipSourceStartMs": 700, "clipSourceEndMs": 3300,
             "timelineStartMs": 0, "timelineEndMs": 2600,
             "textEn": "...", "textPt": "..." }],
  "narration": "awaiting_script_approval",
  "message": "...", "error": null, "updatedAt": "..." }
```

`clipId`/`captionId` + tempos são o que o agente usa na etapa seguinte
(roteiro aprovado → narração → montagem) via ops do contexto `ttk` do
projeto criado (`ttk\projects\<ttkEditorProjectId>\`). Nada abre na
tela do Juliano em nenhum passo.

### Op `build_tiktok_moment_project` (contexto `projects`) — vídeo de UM moment, editável e aberto no editor

Depois do roteiro aprovado pelo Juliano, monta o vídeo de **um**
Learning Moment escolhido como projeto TTK editável próprio e, por
padrão, **abre no editor TikTok** para ele validar lá mesmo
(`open: false` desliga). Estrutura: gancho (narração + texto grande)
→ cena do moment com a caption bilíngue EN/PT original → explicação
(narração + expressão em destaque) → fechamento (narração + CTA),
com pausas de 300ms (`gapMs` 0–2000). O visual sob as narrações é o
próprio corte repetido e mudo — mesmo vídeo já baixado (hardlink/
cópia única na importação), nenhum download novo; o áudio original só
toca na cena, nunca por cima da narração. As narrações chegam como
arquivos de áudio já gerados (paths absolutos no PC; voz gerada pelo
agente depois do roteiro aprovado — nada de voz automática aqui).

```json
{ "version": "1.0", "context": "projects", "ops": [
  { "op": "build_tiktok_moment_project",
    "ttkEditorProjectId": "<editor do projeto TikTok dos moments>",
    "cutIndex": 8,
    "hookText": "Você sabe dizer “onde você tá se metendo” em inglês?",
    "hookAudioPath": "C:\\Users\\jsouz\\Documents\\ihub-tiktok-suits\\hook.mp3",
    "expressionText": "what you're getting yourself into",
    "explanationAudioPath": "C:\\Users\\jsouz\\Documents\\ihub-tiktok-suits\\explanation.mp3",
    "closingText": "Aula completa e grátis no iHub English — link na bio",
    "closingAudioPath": "C:\\Users\\jsouz\\Documents\\ihub-tiktok-suits\\closing.mp3" }
] }
```

- Origem: `ttkEditorProjectId` (estado `tiktok`) ou `projectId`/`name`
  do projeto `ttk_media` dos moments. Moment: `cutIndex` (índice em
  `tiktok.cuts`) ou `clipId`. `title` opcional nomeia o projeto
  (padrão `TikTok — <expressão>`).
- Estado publicado: `tiktokMomentProject` no contexto `projects`
  (`status: building|created|error`, ids, `totalMs`, `parts` com os
  tempos de gancho/cena/explicação/fechamento, `opened`).
- Erro (corte inexistente, áudio sem duração, importação falha) vira
  estado `error` com motivo e o projeto vazio é removido, sem órfão.
- Exportar MP4 continua sendo ação do editor (botão Exportar); este
  fluxo entrega o projeto editável aberto para validação/ajuste.

## IA local — APOSENTADA (22/12/2026)

Decisão do Juliano no mesmo dia em que ela entrou: o Qwen3 4B em CPU
era **lento demais pro uso real** ("muito lento se for comparar o que
usamos dela, a economia não se paga" — ~12 min pra rascunhar 24 cues,
ainda exigindo revisão cue a cue). A produção voltou **100% pro
Jokeborg direto**: tradução, moments e roteiro sem rascunho local, sem
fila, sem polling, sem indicador na home.

O que restou é só **limpeza de disco**: Configurações → aba **IA local**
mostra quanto o modelo/motor antigos ainda ocupam (**~2,5 GB** =
modelo Qwen3 4B Q4_K_M 2.497.280.256 bytes + motor llama.cpp ~25 MB) e
apaga com confirmação. Ops (contexto `projects`): `local_ai_status` e
`local_ai_delete` (confirm:true) continuam; `local_ai_download`,
`local_ai_cancel_download`, `local_ai_load`, `local_ai_unload`,
`local_ai_task` e `local_ai_cancel_task` respondem **erro claro de
aposentadoria** (produções antigas não quebram, só não rascunham mais).
Estado publicado: `localAi: {retired: true}`. Exemplo:
`docs/examples/ai-edit-local-ai.json`.

## HyperFrames — motor motion (v0.4.0, 22/12/2026)

Pedido do Juliano após ler a documentação oficial: HyperFrames
(HeyGen, **Apache-2.0 — grátis, comercial livre, sem conta**) como
motor de exportação motion **ao lado do TTK atual** (fallback intacto).
Vídeo = HTML animado (GSAP), Chrome headless captura frame a frame,
FFmpeg codifica; determinístico. Runtime sob demanda:
**nada baixa sem ação explícita** — clique em Configurações → aba
HyperFrames (custo avisado antes: **~350 MB** = Node 22 ~35 MB +
CLI `hyperframes@0.10.63` pinado + Chrome headless ~286 MB) ou op
`hyperframes_download` com `confirmDownload:true`. Download com
progresso visível, cancelável, checksum SHA-256 conferido (Node e GSAP
fixos conhecidos). Telemetria do CLI desligada. GSAP vai local na
composição (`assets/gsap.min.js`) — render offline.

Ops (contexto `projects`): `hyperframes_status`,
`hyperframes_download` (confirmDownload:true),
`hyperframes_cancel_download`, `hyperframes_delete` (confirm:true),
`hyperframes_render`, `hyperframes_cancel_render` (renderId).
`hyperframes_render` aceita `html` (composição completa gerada pelo
Jokeborg) **ou** `template` iHub `{expression, meaningPt, highlight?,
connected?{a,b,spoken}, exampleEn?, examplePt?, duration?}` — fundo
vivo, expressão palavra a palavra, significado, connected speech com
arco e palavras juntando até a forma falada, karaoke do exemplo,
endcard; safe area calibrada (útil x 3–84%, y 10–83%). Campos
opcionais: `title`, `outputName`, `quality` (draft|looks|delivery),
`fps`. Fila sequencial visível na Central de processamento e no
painel; estado publicado em `hyperframes: {status, renders}` com
`outputPath` do MP4 quando pronto. Exemplo:
`docs/examples/ai-edit-hyperframes.json`.

Limites honestos: render leva minutos em segundo plano (~3,3 s de
render por segundo de vídeo em CPU/software GL no teste; micro-aula
de 60–110 s ≈ 4–8 min) — não é instantâneo como o export TTK atual,
que continua sendo o fallback rápido. Projeto jovem (releases quase
diárias): CLI pinado em 0.10.63 até decisão de atualizar.

## Export TikTok HyperFrames/GSAP (v0.4.13, 23/12/2026)

O botão **Exportar MP4** do editor usa o HyperFrames real quando o
runtime está baixado: a timeline (clipes, textos/legendas karaoke,
elementos, overlays, keyframes) vira uma composição HTML+GSAP
(`features/hyperframes/timeline-composition.ts`), as mídias são
copiadas para `assets/` da composição e o render (Chrome headless
frame a frame) é copiado para o destino escolhido. O botão
**Preview HyperFrames** mostra a MESMA composição num iframe
(driver de playhead só no preview): preview = export. Sem runtime,
o export TTK/FFmpeg continua como fallback (aproximação).
Templates motion em `MOTION_TEMPLATES` (Inglês em 1 minuto 60s,
Expressão em contextos, Tente falar, Cena de filme explicada);
`inglesEmUmMinutoComposition` monta o formato de 60.000 ms.

## CenaLab integrado (v0.4.22, 27/12/2026)

CenaLab virou módulo leve dentro do Nova (Modelos → CenaLab), sem
servidor separado: pipeline de 9 etapas, fichas, planos com câmera,
portões (roteiro aprovado antes de voz, fichas vistas, animatic
aprovado antes de geração/especificação) e log auditável. Estado por
projeto do Nova; painel reflete ops do Modo IA sem F5.

Op do Editar como IA: `{"op":"cenalab_op","projectId":"<id>","cenalabOp":"demo"}`
ou `"criar_projeto"` / qualquer operação nomeada do núcleo
(`definir_roteiro`, `aprovar_roteiro`, `definir_estilo`,
`adicionar_ficha`, `criar_plano`, `definir_camera`,
`adicionar_entidade`, `definir_keyframe`, `aprovar_animatic`,
`avancar_etapa`, `registrar_job_geracao`, `registrar_take`,
`registrar_qa_take`, `escolher_take`, `definir_timeline`,
`definir_audio`, `registrar_export`, `autorizar_postagem`, …) com
`params`. Planos viram cartões lower-third na timeline (tempo/câmera).
Especificação por plano sai pelo painel (.md); MP4 do rascunho nunca
sobe para o modelo de vídeo.

## Área de Animação (v0.4.28, 27/12/2026)

Nova área **Animação** na tela inicial e em **Modelos** no editor:
ANIM-01..ANIM-20, ANIM-08B e técnicas depth/LoRA/Caju Anima Engine,
cada modo com imagem de prévia, especificação individual
(`docs/animacoes/<id>.md`) e motor ligado. Aplicar configura preset
2.5D/câmera nas camadas, sincroniza elementos ao onset da fala e,
quando a spec pede, cria rig Rafa por troca de assets e/ou depth na
primeira imagem overlay. CenaLab continua na mesma aba para modos de
cena. Não inventa roteiro/voz/assets finais nem publica.

Op do Editar como IA:
`{"op":"apply_animation_mode","mode":"anim-01","projectId":"<id>"}`
(modos: anim-01..anim-20, anim-08b, tecnica-depth, tecnica-lora,
tecnica-caju; `rig:false`/`depth:false` desligam os automáticos,
`camera`/`rig`/`depth` refinam).
