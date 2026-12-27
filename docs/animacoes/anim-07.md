# ANIM-07 — Narração Manda

## O que é
Voz primeiro: cada elemento entra quando a narração o cita.

## Uso ideal
Tutorial animado e padrão de sincronia.

## Estrutura obrigatória
1. Narração
2. elemento citado
3. card
4. progresso
5. fecho

## Sincronia
Onset medido da fala real, nunca adiantar resposta. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Legenda curta, palavra-chave colorida, progresso visível. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-07.

## QA antes de entregar
Tabela fala x visual e frames de troca. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
