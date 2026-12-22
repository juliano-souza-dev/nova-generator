# Nova Generator

Aplicação desktop para criação, edição e exportação de materiais educacionais de inglês.

- Desktop: Tauri 2 + React 19 + TypeScript + Vite.
- Backend nativo: Rust.
- Arquitetura: monólito modular.
- Runtime, ferramentas, modelos, provedores, credenciais e armazenamento de recursos são responsabilidades do próprio Nova Generator.

## Desenvolvimento

Requisitos: Node.js, npm e Rust estável.

```bash
npm install --no-audit --no-fund --no-package-lock
npm run build-web
npm run tauri --workspace @nova-generator/desktop -- dev
```

## Runtime e recursos

O Nova Generator é o único proprietário do seu ambiente de execução. Não existe serviço, aplicativo ou gerenciador externo obrigatório para iniciar, configurar ou utilizar a aplicação.

O próprio aplicativo deve:

- detectar e preparar dependências necessárias;
- instalar recursos opcionais sob demanda;
- manter ferramentas, modelos, workers e caches em diretórios pertencentes à aplicação;
- gerenciar configurações e credenciais com segurança, sem expor segredos ao React, aos logs ou a argumentos de processos;
- apresentar o estado das instalações, progresso, logs e possibilidade de cancelamento quando aplicável.

Nenhum módulo deve depender de um runtime externo ou de arquivos de configuração provisionados por outra aplicação.

## Documentação técnica

Consulte `ARCHITECTURE.md` para os princípios de modularização, direção das dependências e contratos internos.

O documento `docs/WORD-BY-WORD-SYNC.md` descreve o alinhamento incremental por blocos.

## App instalado e atualização automática

No Windows, instale uma vez o `-setup.exe` da
[release mais recente](https://github.com/juliano-souza-dev/nova-generator/releases/latest).
Depois disso, o Nova verifica atualizações ao abrir, baixa a versão nova
assinada e se atualiza sozinho, sem `git pull` nem build manual.
Fluxo completo, lançamento de versão e chave de assinatura em
`docs/UPDATES.md`.
