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
| `ai-edit-state.json` | Nova | IA | Resumo atual da timeline (textos, clipes, playhead) |

O painel do modo IA mostra os dois caminhos exatos. Ao ligar, o conteúdo que
já estiver no `ai-edit.json` **não** é reaplicado (baseline); só mudanças
posteriores geram aplicação. Escreva o arquivo de forma atômica (temporário +
rename) ou de uma vez só — escritas parciais/vazias são ignoradas e a próxima
leitura completa é aplicada. Limite: 5 MB por arquivo.

## Formato das operações

```json
{ "version": "1.0", "ops": [ /* operações em ordem */ ] }
```

Escopo v1: **camadas de texto**. Legendas nunca são criadas, alteradas ou
removidas por este modo. IDs são estáveis: se a IA manda `id`, ele é
respeitado; `add_text` com id existente vira update (reenvio idempotente).
Erros (JSON inválido, id inexistente, op desconhecida) aparecem no painel do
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

## Estado publicado (`ai-edit-state.json`)

Atualizado (debounce de 600 ms) sempre que textos/clipes/playhead mudam, só
com o modo ligado:

```json
{
  "version": "1.0",
  "projectId": "…",
  "updatedAt": "2026-12-20T20:13:00.000Z",
  "playheadMs": 0,
  "texts": [{ "id": "b03", "text": "TAKE A *PICTURE*", "startMs": 8100, "endMs": 9700, "x": 50, "y": 72, "fontSize": 84, "color": "#ffffff", "accent": "#B8F34A", "preset": "pop", "visible": true }],
  "captionsCount": 0,
  "clips": [{ "id": "…", "assetId": "…", "timelineStartMs": 0, "sourceStartMs": 0, "sourceEndMs": 5000 }]
}
```

## Implementação

- Backend: `apps/desktop/src-tauri/src/ttk/commands/ai_edit.rs` — comandos
  `ai_edit_watch_start` / `ai_edit_watch_stop` / `ai_edit_write_state`;
  watcher por polling (400 ms, sem dependência nova) emitindo o evento
  `ai-edit:ops`. `projectId` validado como UUID (sem path traversal), como
  nos demais comandos de projeto.
- Frontend: `features/ai-edit/ops.ts` (parser/aplicador puro) +
  painel/toggle em `EditorWorkspace.tsx`. Aplicar usa os setters existentes
  (`setMotion`), então o autosave persiste normalmente; o playhead não se
  move e o último elemento tocado fica selecionado.
- Desligado = nenhum watcher rodando.
