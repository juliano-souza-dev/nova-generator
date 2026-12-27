# ANIM-01 — Pausa do Guia

## O que é
Diálogo desenhado, personagem trava, guia pausa e cards empilham, retomada com sucesso.

## Uso ideal
Série Situations e inglês de sobrevivência.

## Estrutura obrigatória
1. Diálogo EN
2. trava
3. pausa guiada
4. cards EN+PT
5. retomada
6. celebração

## Sincronia
Balão com a fala; card só quando a expressão é falada. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Cenário desenhado, balões, cards brancos esquerda, profundidade correta. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-01` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-01.

## QA antes de entregar
Atendente atrás do balcão, boca/mãos/pose, cards no onset. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
