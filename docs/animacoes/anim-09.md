# ANIM-09 — E Se Narrado

## O que é
Hipótese com perigo concreto, números-objeto, falso fim e reviravolta.

## Uso ideal
What-if e retenção.

## Estrutura obrigatória
1. E se?
2. causa
3. números
4. pergunta
5. falso fim
6. twist

## Sincronia
Contadores e objetos nos números falados. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Escala exagerada, contadores, câmera subindo. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-09` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-09.

## QA antes de entregar
Números conferidos e twist plantado. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
