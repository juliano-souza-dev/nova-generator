# ANIM-17 — Duelo Versus Blockbuster

## O que é
Dois ícones, poderes opostos, escalada, derrota legível e objeto-motivo.

## Uso ideal
Série versus e canal dark.

## Estrutura obrigatória
1. Pergunta
2. encarada
3. escalada
4. clímax
5. fecho quieto

## Sincronia
Golpe e virada nos beats da narração. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Escala blockbuster, elementos opostos, objeto plantado. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `comemorar`, refinável por cues/apply_rig.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-17.

## QA antes de entregar
Design próprio, sem copiar ícone protegido. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
