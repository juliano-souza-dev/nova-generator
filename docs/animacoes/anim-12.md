# ANIM-12 — Mascote Apresentador

## O que é
Mascote apresenta a si e demonstra o próprio pipeline.

## Uso ideal
Canal sem rosto e bastidores.

## Estrutura obrigatória
1. Prova
2. promessa
3. poses
4. abas
5. objeções
6. CTA

## Sincronia
Interface acende/riscada na frase citada. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Palco escuro, mascote grande, UI como cenário. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `acenar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-12.

## QA antes de entregar
Sem promessa de renda; gestos contidos. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
