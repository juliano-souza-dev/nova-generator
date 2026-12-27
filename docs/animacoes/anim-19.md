# ANIM-19 — Mundo Editável

## O que é
Parâmetros globais mudam por fala; trocar uma palavra troca objeto-herói.

## Uso ideal
Bastidor Nova/CenaLab e vocabulário.

## Estrutura obrigatória
1. Hora
2. estação
3. tamanho
4. gravidade
5. troca de palavra

## Sincronia
Parâmetro muda no onset citado. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Código visível como prova, mundo vivo, checklist. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-19.

## QA antes de entregar
Sem isca de comentário; mudança legível. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
