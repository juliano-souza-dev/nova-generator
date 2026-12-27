# ANIM-08B — Tema Vira Short

## O que é
Tema vira fatos verificados, roteiro, voz, storyboard e QA quadro a quadro.

## Uso ideal
História curiosa animada.

## Estrutura obrigatória
1. Tema
2. fatos
3. roteiro
4. voz
5. storyboard
6. QA

## Sincronia
Card de fato no onset da fala. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Personagem flat em cenário 2.5D/3D. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-08b.

## QA antes de entregar
Fatos com fonte e frames conferidos. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
