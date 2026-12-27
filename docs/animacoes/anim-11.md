# ANIM-11 — Mundo por Comando

## O que é
Personagem 2D em mundo 3D vivo que muda por comando na fala.

## Uso ideal
Demonstração meta e peça especial.

## Estrutura obrigatória
1. Mundo
2. comando
3. mudança
4. reação
5. novo comando

## Sincronia
Mudança no onset do comando. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
2D chapado em cenário 3D, luz/clima/câmera vivos. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-08` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `comemorar`, refinável por cues/apply_rig.
- Depth em imagem única: aplicado à primeira imagem overlay; mapa/intensidade refináveis no painel.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-11.

## QA antes de entregar
Personagem integrado, não flutuando. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
