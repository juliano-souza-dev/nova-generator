# Atualização automática e releases (Windows)

O Nova Generator instalado verifica atualizações ao abrir. Havendo uma versão
nova publicada no GitHub Releases, ele baixa em segundo plano, mostra um aviso
discreto, instala e reinicia sozinho. Se uma produção estiver rodando ou
esperando o agente, o download acontece, mas a instalação espera o trabalho
terminar. Sem rede ou sem release nova, ele abre normalmente, sem bloquear.

Em modo dev (`tauri dev`), a verificação não roda.

## Como funciona

- O app consulta
  `https://github.com/juliano-souza-dev/nova-generator/releases/latest/download/latest.json`.
- O manifesto `latest.json`, o instalador NSIS (`-setup.exe`) e a assinatura
  (`.sig`) são publicados pelo workflow `.github/workflows/release.yml`
  usando a action oficial `tauri-apps/tauri-action`.
- Antes de instalar, o plugin oficial `tauri-plugin-updater` verifica a
  assinatura do instalador com a chave pública em
  `apps/desktop/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).
  Atualização sem assinatura válida é recusada.
- A instalação no Windows é passiva (`installMode: passive`): barra de
  progresso, sem cliques, e o app reabre na versão nova.

## Primeira instalação (uma vez)

1. Abra a release mais recente no GitHub:
   <https://github.com/juliano-souza-dev/nova-generator/releases/latest>
2. Baixe o arquivo terminado em `-setup.exe`.
3. Execute e instale normalmente (instalação para o usuário atual, sem
   precisar de administrador).
4. Se o Windows SmartScreen mostrar "O Windows protegeu seu computador",
   clique em **Mais informações** e depois **Executar assim mesmo**. Isso
   acontece porque o instalador ainda não tem assinatura de código
   Authenticode (certificado pago, separado da assinatura do atualizador).
   A integridade da atualização continua garantida pela assinatura do
   updater descrita acima.
5. Abra o Nova instalado. Daí em diante, ele se atualiza sozinho; não é mais
   necessário `git pull` nem build manual para usar a versão nova.

Os dados do app (projetos, configurações e a conexão com o iHub no cofre do
Windows) ficam no diretório de dados do aplicativo e são preservados nas
atualizações.

## Lançar uma versão nova (1 passo)

Pré-requisito único: o secret de assinatura configurado (próxima seção).

Opção A — pela interface do GitHub (recomendada):

1. GitHub → repositório `nova-generator` → **Actions** → **Release Windows**
   → **Run workflow**.
2. Informe a versão nova (ex.: `0.2.1`) e execute. Deixe "rascunho"
   desmarcado para a atualização chegar ao app instalado.
3. O workflow alinha a versão nos manifestos, gera os ícones, builda o
   instalador Windows, assina, cria a tag `v0.2.1` e publica a release com
   `latest.json`. Na próxima abertura, o Nova instalado se atualiza.

Opção B — por tag:

```bash
npm run version:set -- 0.2.1
git add -A && git commit -m "chore: release v0.2.1"
git tag v0.2.1
git push origin main v0.2.1
```

A tag precisa bater com a versão dos arquivos; o workflow valida e falha
antes de buildar se estiver diferente.

### Versionamento

A versão vive alinhada em quatro lugares: `package.json`,
`apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml` e
`apps/desktop/src-tauri/tauri.conf.json`. Use sempre o script:

```bash
npm run version:set -- 0.2.1   # atualiza os quatro
npm run version:check          # confere o alinhamento
```

Incremente a cada release: correção `0.2.1`, recurso novo `0.3.0`. O
atualizador só oferece versão maior que a instalada.

## Chave de assinatura do atualizador

- A chave **pública** fica no repositório, em `tauri.conf.json`.
- A chave **privada** nunca entra no repositório. Ela precisa estar no
  GitHub como secret do repositório:
  **Settings → Secrets and variables → Actions → New repository secret**
  - Nome: `TAURI_SIGNING_PRIVATE_KEY`
  - Valor: o conteúdo inteiro do arquivo da chave privada.
  - A chave atual foi gerada sem senha, então
    `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` não é necessário (o workflow já o
    lê se um dia existir).
- Faça backup da chave privada fora do GitHub (gerenciador de senhas ou
  mídia offline). O secret do GitHub não pode ser lido de volta.
- **Se a chave privada for perdida**, nenhuma release nova conseguirá assinar
  atualizações que os apps já instalados aceitem. A saída seria gerar um par
  novo, trocar a chave pública no código e reinstalar o app manualmente uma
  vez em cada máquina. Por isso o backup importa.

Sem o secret, o workflow de release para no primeiro passo com erro claro e
não publica release quebrada.

## Ícones

A fonte versionada do ícone é `apps/desktop/src-tauri/icons/icon.svg`. Os
binários (PNG RGBA, ICO, ICNS) são gerados com:

```bash
npm run icons
```

A CI e o workflow de release rodam esse passo antes de compilar. Isso corrige
o erro antigo `icon is not RGBA`: o `icon.png` anterior era paletizado e o
`tauri::generate_context!` exige PNG RGBA.
