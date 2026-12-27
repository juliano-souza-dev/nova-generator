# ANIM-02 — Cena Explicada

## O que é
Cena de filme/série com expressão destacada, explicação PT e outro contexto.

## Uso ideal
Learning Moments.

## Estrutura obrigatória
1. Cena
2. expressão destacada
3. significado
4. connected speech
5. novo contexto

## Sincronia
Legenda karaoke por palavra; explicação após trecho. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Cena grande, EN+PT, alvo laranja, ilustração do significado. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-02.

## QA antes de entregar
Um speaker por cue, sem repetir linha da cena no exemplo. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
