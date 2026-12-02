# Contrato de exportação do Editor de Mídia

Contrato: `nova-generator-media-editor/1.0`

O pacote representa somente arquivos e resultados técnicos produzidos no Editor de Mídia. Ele não é um pacote de aula nem uma jornada de aprendizagem.

## Estrutura

- `project`: identificador e nome do projeto.
- `assets`: arquivos vinculados ao projeto, incluindo vídeo, áudio e imagem.
- Metadados do asset: ID, nome, tipo, tamanho, caminho relativo, origem, duração e limites do corte.
- `subtitles`: presente nos assets de vídeo; contém idioma e cues.
- Cada cue preserva ID, ordem, início/fim em milissegundos, idioma, texto original, tradução PT-BR e alinhamento temporal das palavras.
- `word_translations`: traduções editoriais por palavra, quando disponíveis.
- `semantic_units`: grupos de palavras exclusivamente para preservar o sentido na tradução da legenda.

## Fora do contrato

Não incluir conteúdo pedagógico, marcações de vocabulário para o aluno, explicações, microaulas, exercícios, Shadowing, Anki/SVGANKI, Smart Learning Moments, atividades ou estrutura de sete dias.

A presença de `semantic_units` não concede significado pedagógico aos grupos. Eles são dados editoriais de tradução e devem permanecer vinculados à cue de origem.

## Portabilidade

O pacote usa IDs e caminhos relativos. Não deve incluir caminhos absolutos da máquina, segredos, configurações locais ou estado de execução do Nova Generator.
