# ANIM-03 — Expressão em Contextos

## O que é
Uma expressão ouvida várias vezes em contextos e vozes, loop curto.

## Uso ideal
Vitrine rápida e replay.

## Estrutura obrigatória
1. Hook
2. contexto 1
3. contexto 2
4. contexto 3
5. loop

## Sincronia
Card fixo; troca de cena no onset de cada fala. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Card EN+PT fixo, cenas curtas variadas. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-06` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-03.

## QA antes de entregar
Contextos realmente diferentes e áudio limpo. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
