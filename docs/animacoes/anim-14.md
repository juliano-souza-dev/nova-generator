# ANIM-14 — Conto Sombrio 3D

## O que é
Conto narrado 1ª pessoa em 3D low-poly, regra única e reviravolta.

## Uso ideal
Canal dark longo e listening.

## Estrutura obrigatória
1. Regra
2. apego
3. dúvida
4. crise
5. falsa vitória
6. twist

## Sincronia
Gesto decisivo no onset exato. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Bloquinhos, paleta por ato, escala/crowd. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: não automático neste modo.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-14.

## QA antes de entregar
Sem legenda quando formato pede; twist relê dom. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
