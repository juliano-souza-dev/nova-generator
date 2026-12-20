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

## Formato das operações

```json
{ "version": "1.0", "ops": [ /* operações em ordem */ ] }
```

Escopo: **camadas de texto, clipes de mídia e elementos animados** da
timeline. Legendas nunca
são criadas/removidas diretamente por este modo; as legendas de um clipe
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
`pop|slide|zoom|typewriter|impact|composition`. Tempos em ms absolutos na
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

`kind`: `title|lower-third|shape|progress-bar`. Campos opcionais: `id`
(gerado se ausente), `text` (`*palavra*` = destaque em `accentColor`),
`startMs`, `endMs`/`durationMs`, `x`/`y` (% do canvas 1080×1920, centro do
elemento), `width`/`height`/`fontSize` (px do canvas), `color`,
`accentColor` (alias `accent`), `backgroundColor` (faixa/barra), `opacity`
(0–1), `shape` (`rounded-rect|circle|line|arrow`, p/ `shape`), `entrance`
(`none|fade|slide-left|slide-up|pop`), `entranceDurationMs`,
`progressPosition` (`top|bottom`, p/ `progress-bar`), `glowEnabled`,
`glowColor`, `glowRadius`, `glowIntensity`, `glowPulse`, `visible`.
Valores fora da faixa são clampados como na persistência (ex.: `fontSize`
18–180, cores `#rrggbb`).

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

## Estado publicado (`ai-edit-state.json`)

Atualizado (debounce de 600 ms) sempre que textos/clipes/elementos/playhead
mudam, só com o modo ligado:

```json
{
  "version": "1.0",
  "projectId": "…",
  "updatedAt": "2026-12-20T20:13:00.000Z",
  "playheadMs": 0,
  "texts": [{ "id": "b03", "text": "TAKE A *PICTURE*", "startMs": 8100, "endMs": 9700, "x": 50, "y": 72, "fontSize": 84, "color": "#ffffff", "accent": "#B8F34A", "preset": "pop", "visible": true }],
  "captionsCount": 0,
  "clips": [{ "id": "…", "assetId": "…", "assetName": "cena-01-camera.jpg", "kind": "image", "timelineStartMs": 0, "sourceStartMs": 0, "sourceEndMs": 9800, "durationMs": 9800, "timelineEndMs": 9800 }],
  "assets": [{ "id": "…", "name": "cena-01-camera.jpg", "kind": "image", "durationMs": null }],
  "elements": [{ "id": "…", "kind": "title", "text": "Aprenda *inglês* de verdade", "startMs": 800, "endMs": 3800, "x": 50, "y": 30, "visible": true }]
}
```

## Implementação

- Backend: `apps/desktop/src-tauri/src/ttk/commands/ai_edit.rs` — comandos
  `ai_edit_watch_start` / `ai_edit_watch_stop` / `ai_edit_write_state`;
  watcher por polling (400 ms, sem dependência nova) emitindo o evento
  `ai-edit:ops`. `projectId` validado como UUID (sem path traversal), como
  nos demais comandos de projeto.
- Frontend: `features/ai-edit/ops.ts` (parser/aplicador puro, textos +
  clipes + elementos) + painel/toggle em `EditorWorkspace.tsx`. Aplicar usa
  os setters existentes (`setMotion`/`setClips`/`setMotionElements`), então
  o autosave persiste
  normalmente; o playhead não se move e o último elemento tocado fica
  selecionado. `add_media` com `path` pré-importa via `import_media_files`
  e atualiza a biblioteca (`onAssetsImported`) antes de aplicar as ops.
- Desligado = nenhum watcher rodando.
