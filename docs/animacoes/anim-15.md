# ANIM-15 — Cantiga Animada

## O que é
Letra vira cena plano a plano com tempos medidos no áudio.

## Uso ideal
Cantiga e nursery rhyme.

## Estrutura obrigatória
1. Verso
2. cena
3. ação no beat
4. cena-ponte
5. fecho

## Sincronia
Impacto e gesto no beat/verso. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Cena 1 referência de consistência, coreografia anatômica. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `pular`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-15.

## QA antes de entregar
Um oponente por vez, continuidade. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
