# TÉCNICA — Depth Map 2.5D

## O que é
Imagem única ganha profundidade por mapa manual e shader preview=export.

## Uso ideal
Foto de produto e cenário.

## Estrutura obrigatória
1. Imagem
2. mapa
3. intensidade
4. câmera
5. QA

## Sincronia
Início pode alinhar ao onset da fala. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Branco perto, preto longe, zoom de segurança. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=tecnica-depth.

## QA antes de entregar
Sem halo/borda vazia; texto fora do displacement. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
