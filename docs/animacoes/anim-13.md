# ANIM-13 — Produto Animado

## O que é
Dor, virada, mecanismo, benefícios, preço em etiqueta e CTA.

## Uso ideal
Shopee/TikTok Shop e iHub.

## Estrutura obrigatória
1. Dor
2. solução
3. mecanismo
4. benefícios
5. preço
6. CTA

## Sincronia
Preço só quando valor é falado. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Produto herói, depth em foto, contadores-objeto. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-13.

## QA antes de entregar
Preço/especificação reais verificados. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
