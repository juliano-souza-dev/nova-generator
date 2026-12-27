# TÉCNICA — Caju Anima Engine

## O que é
Código dono da história; IA só restyle fotográfico mantendo composição.

## Uso ideal
Personagem 2D em mundo cinematográfico.

## Estrutura obrigatória
1. Roteiro
2. vídeo puro
3. quadros-chave
4. restyle
5. animação
6. QA

## Sincronia
Timeline trava pose/câmera/timing antes do restyle. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
2D chapado, fundo fotográfico, partículas, bloom, câmera fechada. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=tecnica-caju.

## QA antes de entregar
Comparar puro x restyle x referência; transparência de método. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
