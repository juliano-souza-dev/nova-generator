# ANIM-16 — Piloto Infantil

## O que é
Piloto curto sem rosto: personagem, problema e final; ficha trava identidade.

## Uso ideal
Bento e Lila e historinha iHub.

## Estrutura obrigatória
1. Ficha
2. problema
3. tentativas
4. final

## Sincronia
Troca de cenário no comando/fala. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Personagens consistentes, cenário simples e legível. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `andar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-16.

## QA antes de entregar
História distinta por episódio, sem template morto. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
