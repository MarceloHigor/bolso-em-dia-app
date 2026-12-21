# Bolso em Dia — aplicativo independente instalável

Controle financeiro pessoal: receitas e despesas com categorias criadas por
você (nada vem pronto), dívidas fixas com vencimento (parcela do carro,
aluguel, assinaturas), relatórios por período e orçamento mensal por
categoria. Tema Automático/Claro/Escuro e notificações de dívidas pendentes.

**Padrão de armazenamento: só neste telefone.** Na primeira abertura o
aplicativo já funciona completo, sem conta, sem token e sem internet; os
dados ficam no armazenamento local do aparelho e o topo mostra
**“Só neste telefone”**. Salvar também na nuvem (GitHub) é uma opção visível
em **Mais → Nuvem (opcional)**, desligada por padrão.

> Este pacote **não contém dados pessoais nem token**. Começa vazio, sem
> categorias prontas: quem instala cria as suas (há sugestões de um toque,
> como Uber, 99, Salário CLT, Filho, Carro — nada é criado sozinho).

## Arquivos do pacote

| Arquivo | O que é |
| --- | --- |
| `index.html` | Página do aplicativo |
| `app.js` | Lógica (lançamentos, dívidas, relatórios, sincronização) |
| `app.css` | Visual, incluindo tema escuro |
| `prefs.js` | Tema Automático/Claro/Escuro e notificações deste aparelho |
| `manifest.webmanifest` | Identidade de instalação (standalone) |
| `sw.js` | Service worker (funciona offline depois da primeira abertura) |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `icon.svg` | Ícones de instalação |

## Como publicar (passo a passo)

São **dois repositórios separados**: o aplicativo (público, sem dados) e os
dados (privado, só registros em texto).

### 1. Criar os repositórios no GitHub

1. Crie um repositório **público** chamado **`bolso-em-dia-app`**
   (somente o aplicativo; nenhum dado pessoal vai para ele).
2. Crie um repositório **privado** chamado **`bolso-em-dia-dados`**
   (somente o arquivo `dados.json` com os registros).
3. Se for publicar com ajuda da Muse, selecione os dois repositórios no
   acesso dela quando ela pedir.

### 2. Publicar os arquivos do aplicativo

Envie para a raiz do `bolso-em-dia-app` todos os arquivos deste pacote
(`index.html`, `app.js`, `app.css`, `prefs.js`, `manifest.webmanifest`,
`sw.js` e os ícones). Não envie nenhum arquivo de dados para esse
repositório.

### 3. Ativar o GitHub Pages

No repositório `bolso-em-dia-app`: **Settings → Pages → Source: Deploy from
a branch → Branch: `main`, pasta `/(root)` → Save**.

O aplicativo fica em:

```
https://SEU-USUARIO.github.io/bolso-em-dia-app/
```

(A primeira publicação pode levar alguns minutos para sair do 404.)

### 4. Instalar no telefone

1. Abra o endereço acima no Chrome do telefone.
2. Menu (⋮) → **Instalar aplicativo** (ou “Adicionar à tela inicial”,
   conforme o aparelho).
3. Abra pelo ícone instalado. Ele deve abrir sem barra de navegador e
   aparecer na lista de aplicativos do telefone. Se só criar um atalho que
   abre no navegador, a instalação não foi concluída.
4. Na primeira abertura ele já funciona **só neste telefone**. Cadastre suas
   categorias em **Mais → Minhas categorias** antes dos lançamentos.

### 5. (Opcional) Ativar a nuvem no seu aparelho

Só faça isto se quiser os dados também no repositório privado — por
exemplo, para não perder tudo se trocar de telefone.

1. No GitHub, gere um **token fino** (fine-grained) em
   `https://github.com/settings/personal-access-tokens/new`:
   - Nome sugerido: `Bolso em Dia - celular`
   - Validade: 1 ano (renove antes de vencer)
   - **Repository access:** Only select repositories → somente
     **`bolso-em-dia-dados`**
   - **Permissions → Contents: Read and write** (nada além disso)
2. **Nunca envie o token por mensagem** para ninguém. Ele é colado só
   dentro do aplicativo instalado, no seu aparelho.
3. No aplicativo: **Mais → Nuvem (opcional)** → marque
   **“Salvar também na nuvem (GitHub)”** e preencha:
   - Usuário do GitHub (owner): seu usuário
   - Repositório privado de dados: `bolso-em-dia-dados`
   - Branch: `main`
   - Arquivo de dados: `dados.json`
   - Token fino: cole o token gerado
4. Toque em **Salvar configuração**. O topo passa a mostrar
   “Nuvem sincronizada”. Se o `dados.json` ainda não existir no
   repositório privado, o aplicativo cria.
5. Para voltar a salvar só no telefone, desmarque a opção e salve — os
   dados não são apagados. Em **Mais** também dá para remover o token
   deste aparelho.

Se outra pessoa for usar o mesmo aplicativo com os mesmos dados (por
exemplo, cônjuge), gere um **token separado para cada telefone**, sempre
limitado ao `bolso-em-dia-dados`, para poder revogar um sem afetar o outro.

## Backup

Em **Mais → Backup em arquivo**:

- **Exportar registros** baixa um JSON com categorias, lançamentos, dívidas
  e limites — **sem token** e sem a configuração do aparelho.
- **Importar backup** substitui os dados atuais pelos do arquivo (pede
  confirmação e mostra as quantidades antes).

Atenção: no modo só local, desinstalar o aplicativo ou limpar os dados do
navegador pode apagar os registros. Exporte um backup de vez em quando ou
ative a nuvem.

## Como funciona por dentro

- **Categorias:** criadas por quem usa, separadas em renda e despesa.
  Renomear acompanha os lançamentos; categoria em uso não pode ser
  excluída. Dá para criar categoria nova na hora do lançamento.
- **Lançamentos:** descrição, valor, categoria, data, forma de pagamento e
  situação (já paguei/recebi ou pendente). Pendente pode ser marcado
  pago/recebido com um toque.
- **Dívidas fixas:** nome, valor, próximo vencimento, repetição mensal,
  categoria e forma de pagamento. **Marcar paga** registra o pagamento,
  avança o vencimento um mês (se recorrente) e, se você deixar a opção
  marcada e houver categoria, lança a despesa paga para entrar nos
  relatórios. **Desfazer pagamento** volta atrás, inclusive removendo o
  lançamento criado. Dívida única marcada paga é encerrada.
- **Relatórios:** período (este mês, mês passado, este ano, tudo ou
  personalizado) e recorte (tudo, só receitas, só despesas e — se existir
  uma categoria de despesa com “filho” no nome — só gastos com o filho).
  Mostra totais, saldo, de onde veio/para onde foi o dinheiro por
  categoria e a evolução dos últimos 6 meses. Só entram lançamentos
  pagos/recebidos.
- **Orçamento:** limite mensal por categoria de despesa, com barra de uso
  do mês atual e aviso na tela inicial quando estoura.
- **Notificações:** em **Mais → Notificações**, ative neste aparelho (o
  navegador pede permissão). Dívida vencendo em até 3 dias avisa uma vez
  por vencimento; vencida repete no máximo uma vez por dia. Sem servidor
  de avisos, não há garantia com o aplicativo fechado por muito tempo: a
  verificação acontece ao abrir, ao voltar ao aplicativo e enquanto ele
  está ativo. O aviso visual dentro do aplicativo (tela inicial) funciona
  sempre, mesmo sem permissão de notificação.
- **Tema:** Automático/Claro/Escuro em **Mais → Aparência**, por aparelho.
- **Sincronização:** cada salvamento regrava o `dados.json` inteiro no
  repositório privado usando o SHA da versão lida. Se outra versão foi
  salva antes (conflito), **nada é sobrescrito silenciosamente**: o
  aplicativo mostra o conflito e pede para escolher entre a versão do
  GitHub e as suas alterações. Sem internet, as alterações ficam guardadas
  neste aparelho como pendentes e são enviadas quando a conexão voltar.
- **Segurança:** o código publicado não tem dados nem token; a página só
  pode se conectar a `https://api.github.com` (CSP restritiva); o token
  fica somente no armazenamento local do aparelho configurado.

## Limitações conhecidas

- Sem mesclagem automática registro a registro em conflito de
  sincronização: é preciso escolher uma das versões.
- Notificações dependem do aplicativo ser aberto/estar recente (sem
  servidor push); não é um alarme garantido.
- Quem tiver acesso ao telefone desbloqueado usa o aplicativo configurado;
  mantenha bloqueio de tela e revogue o token se perder o aparelho.
- Valores são registrados manualmente; não há conexão com bancos.
