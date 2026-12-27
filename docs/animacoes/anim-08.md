# ANIM-08 — 3D Cena a Cena

## O que é
Cenas 3D numeradas independentes, personagem consistente e câmera viva.

## Uso ideal
Impacto visual e série especial.

## Estrutura obrigatória
1. Storyboard
2. cena 1
3. cena 2
4. cena 3
5. QA por cena

## Sincronia
Corte e objeto-herói no onset da frase. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
3D estilizado, profundidade, luz e câmera em movimento. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `andar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-08.

## QA antes de entregar
Refazer só cena ruim; consistência do personagem. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
